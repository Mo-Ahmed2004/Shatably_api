import { InvitationStatus, JobPostStatus, NotificationType } from '@prisma/client';
import * as invitationRepo from '../repositories/invitations.js';
import * as applicationRepo from '../repositories/applications.js';
import * as postRepo from '../repositories/posts.js';
import * as providerRepo from '../repositories/providers.js';
import { runInTransaction } from '../repositories/transaction.js';
import { formatProviderSummary, providerDisplayName } from './accounts.js';
import { notify } from './notifications.js';
import { relationToPost } from '../policies/posts.js';
import {
  relationToInvitation,
  canViewInvitation,
  invitationPermissions,
  invitationScopeFor,
} from '../policies/invitations.js';
import { assertTransition } from '../policies/transitions.js';
import { ACTORS } from '../utils/constants.js';
import { AppError, NotFoundError } from '../utils/customError.js';
import { pageMeta } from '../utils/pagination.js';
import logger from '../utils/logger.js';

const invitationLogger = logger.child({ layer: 'service', module: 'invitations' });

// Formatting (also used by the posts service for the post-details screen)
export const formatInvitation = ({ noti_id, jobPost, provider, ...fields }) => {
  const { client, ...post } = jobPost ?? {};
  return {
    ...fields,
    ...(jobPost ? { jobPost: { ...post, client: client?.user ?? null } } : {}),
    ...(provider ? { provider: formatProviderSummary(provider) } : {}),
  };
};

export const presentInvitation = (viewer, inv) => ({
  ...formatInvitation(inv),
  permissions: invitationPermissions(viewer, inv),
});

// Queries
export const listInvitations = async (viewer, query) => {
  const { items, total } = await invitationRepo.list({
    ...query,
    ...invitationScopeFor(viewer),
  });

  return {
    items: items.map((inv) => presentInvitation(viewer, inv)),
    meta: pageMeta(query, total),
  };
};

// Mutations
export const invite = async (viewer, postId, { provider_id, message }) => {
  const post = await postRepo.findById(postId);
  if (!post || relationToPost(viewer, post) !== ACTORS.OWNER) {
    throw new NotFoundError('Post'); // other clients must not learn the post exists
  }
  if (post.status !== JobPostStatus.OPEN) {
    invitationLogger.warn(
      { userId: viewer.u_id, postId, status: post.status },
      'Invite blocked: post is not open'
    );
    throw new AppError('Invitations can only be sent for open posts', 409);
  }

  // Unverified / inactive providers are hidden everywhere, so they are "not found" here too
  if (!(await providerRepo.isVerified(provider_id))) {
    invitationLogger.warn({ userId: viewer.u_id, postId, providerId: provider_id }, 'Invite blocked: provider not verified');
    throw new NotFoundError('Provider');
  }

  const [existingApplication, existingInvitation] = await Promise.all([
    applicationRepo.findByPostAndProvider(postId, provider_id),
    invitationRepo.findByPostAndProvider(postId, provider_id),
  ]);
  if (existingApplication) {
    throw new AppError('This provider has already applied to this post', 409);
  }
  if (existingInvitation) {
    throw new AppError('This provider has already been invited to this post', 409);
  }

  // A concurrent duplicate still fails on @@unique([post_id, provider_id]) -> P2002 -> 409
  const invitation = await runInTransaction(async (tx) => {
    const created = await invitationRepo.create({ post_id: postId, provider_id, message }, tx);
    await notify(
      {
        recipientId: provider_id,
        type: NotificationType.NEW_INVITATION,
        message: `You were invited to apply to '${post.title}'`,
        link: `/posts/${postId}`,
        attachTo: { model: 'jobInvitation', id: created.inv_id },
      },
      tx
    );
    return created;
  });

  invitationLogger.info(
    { userId: viewer.u_id, postId, providerId: provider_id, invId: invitation.inv_id },
    'Invitation sent'
  );
  return presentInvitation(viewer, invitation);
};

export const cancel = async (viewer, invId) => {
  const inv = await invitationRepo.findById(invId);
  if (!inv || relationToInvitation(viewer, inv) !== ACTORS.OWNER) {
    throw new NotFoundError('Invitation');
  }

  const count = await invitationRepo.deleteIfPending(invId);
  if (count === 0) {
    invitationLogger.warn(
      { userId: viewer.u_id, invId, status: inv.status },
      'Invitation cancel blocked: invitation is not pending'
    );
    throw new AppError('Only pending invitations can be cancelled', 409);
  }

  invitationLogger.info({ userId: viewer.u_id, invId, postId: inv.post_id }, 'Invitation cancelled');
};

// Status transitions & side effects
// ACCEPTED only happens by applying (applications service); the invitee can only decline here.
const SIDE_EFFECTS = Object.freeze({
  [InvitationStatus.DECLINED]: (inv, { reason, tx }) =>
    notify(
      {
        recipientId: inv.jobPost.posted_by,
        type: NotificationType.INVITATION_STATUS,
        message: `${providerDisplayName(inv.provider)} declined your invitation to '${inv.jobPost.title}'${reason ? `: ${reason}` : ''}`,
        link: `/posts/${inv.post_id}`,
        attachTo: { model: 'jobInvitation', id: inv.inv_id },
      },
      tx
    ),
});

export const decline = async (viewer, invId, { status, reason }) => {
  const inv = await invitationRepo.findById(invId);
  if (!inv || !canViewInvitation(viewer, inv)) throw new NotFoundError('Invitation');

  const from = inv.status;
  assertTransition('invitation', from, status, relationToInvitation(viewer, inv));

  const updated = await runInTransaction(async (tx) => {
    const count = await invitationRepo.updateStatusGuarded(invId, from, status, tx);
    if (count === 0) {
      invitationLogger.warn(
        { userId: viewer.u_id, invId, from, to: status },
        'Concurrent invitation status change detected'
      );
      throw new AppError('Invitation status was changed by someone else, reload and try again', 409);
    }

    await SIDE_EFFECTS[status]?.(inv, { reason, tx });
    return invitationRepo.findById(invId, tx);
  });

  invitationLogger.info(
    { userId: viewer.u_id, invId, postId: inv.post_id, from, to: status },
    'Invitation status changed'
  );
  return presentInvitation(viewer, updated);
};
