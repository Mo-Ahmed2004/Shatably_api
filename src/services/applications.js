import {
  ApplicationStatus,
  InvitationStatus,
  JobPostStatus,
  NotificationType,
} from '@prisma/client';
import * as applicationRepo from '../repositories/applications.js';
import * as invitationRepo from '../repositories/invitations.js';
import * as postRepo from '../repositories/posts.js';
import * as providerRepo from '../repositories/providers.js';
import * as contractRepo from '../repositories/contracts.js';
import { runInTransaction } from '../repositories/transaction.js';
import { formatProviderSummary, providerDisplayName } from './accounts.js';
import { notify } from './notifications.js';
import { canViewPost } from '../policies/posts.js';
import {
  relationToApplication,
  canViewApplication,
  applicationPermissions,
  applicationScopeFor,
  DECIDABLE_POST_STATUSES,
} from '../policies/applications.js';
import { assertTransition } from '../policies/transitions.js';
import { ACTORS } from '../utils/constants.js';
import { AppError, NotFoundError } from '../utils/customError.js';
import { milestonesSumToBid, milestonesDueAfterStart } from '../utils/milestones.js';
import { pageMeta } from '../utils/pagination.js';
import logger from '../utils/logger.js';

const applicationLogger = logger.child({ layer: 'service', module: 'applications' });

// Formatting (also used by the posts service for the post-details screen)
export const formatApplication = ({ noti_id, provider, ...fields }) => ({
  ...fields,
  ...(provider ? { provider: formatProviderSummary(provider) } : {}),
});

export const presentApplication = (viewer, app) => ({
  ...formatApplication(app),
  permissions: applicationPermissions(viewer, app),
});

// Loads an application the viewer may see (hidden -> 404, we never confirm it exists)
const loadVisible = async (viewer, appId) => {
  const app = await applicationRepo.findWithPost(appId);
  if (!app || !canViewApplication(viewer, app)) throw new NotFoundError('Application');
  return app;
};

// When only part of bid / start_date / milestones is sent, the validator can't compare it with the
// stored values, so the service re-checks the combined result.
const assertMilestonesStillValid = (app, body) => {
  const milestones = body.milestones ?? app.milestones;

  if (body.bid !== undefined || body.milestones !== undefined) {
    if (!milestonesSumToBid(milestones, body.bid ?? app.bid)) {
      throw new AppError('Milestone amounts must add up to the bid', 400);
    }
  }
  if (body.start_date !== undefined || body.milestones !== undefined) {
    if (!milestonesDueAfterStart(milestones, body.start_date ?? app.start_date)) {
      throw new AppError('Milestone due dates must be on or after the start date', 400);
    }
  }
};

// Queries
export const listApplications = async (viewer, query) => {
  const { items, total } = await applicationRepo.list({
    ...query,
    ...applicationScopeFor(viewer),
  });

  return {
    items: items.map((app) => presentApplication(viewer, app)),
    meta: pageMeta(query, total),
  };
};

export const getApplication = async (viewer, appId) => {
  const app = await loadVisible(viewer, appId);
  return { application: formatApplication(app), permissions: applicationPermissions(viewer, app) };
};

// Mutations
// Applying also accepts a matching PENDING invitation, in the same transaction (no "accept invitation" endpoint).
export const apply = async (viewer, postId, body) => {
  const post = await postRepo.findById(postId);
  if (!post) throw new NotFoundError('Post');

  const [myApplication, myInvitation] = await Promise.all([
    applicationRepo.findByPostAndProvider(postId, viewer.u_id),
    invitationRepo.findByPostAndProvider(postId, viewer.u_id),
  ]);
  if (!canViewPost(viewer, post, { myApplication, myInvitation })) {
    throw new NotFoundError('Post');
  }

  if (post.status !== JobPostStatus.OPEN) {
    applicationLogger.warn(
      { providerId: viewer.u_id, postId, status: post.status },
      'Apply blocked: post is not open'
    );
    throw new AppError('This post is no longer accepting applications', 409);
  }
  if (!(await providerRepo.isVerified(viewer.u_id))) {
    applicationLogger.warn({ providerId: viewer.u_id, postId }, 'Apply blocked: provider is not verified');
    throw new AppError('Your account must be verified before you can apply', 403);
  }
  if (myApplication) {
    throw new AppError('You have already applied to this post', 409);
  }
  if (myInvitation?.status === InvitationStatus.PENDING) {
    assertTransition('invitation', InvitationStatus.PENDING, InvitationStatus.ACCEPTED, ACTORS.SYSTEM);
  }

  let viaInvitation = false;
  const application = await runInTransaction(async (tx) => {
    const created = await applicationRepo.create(
      { ...body, post_id: postId, provider_id: viewer.u_id },
      tx
    );
    const name = providerDisplayName(created.provider);

    viaInvitation = (await invitationRepo.markAcceptedIfPending(postId, viewer.u_id, tx)) === 1;
    if (viaInvitation) {
      await notify(
        {
          recipientId: post.posted_by,
          type: NotificationType.INVITATION_STATUS,
          message: `${name} accepted your invitation to '${post.title}' by applying`,
          link: `/posts/${postId}`,
          ...(myInvitation ? { attachTo: { model: 'jobInvitation', id: myInvitation.inv_id } } : {}),
        },
        tx
      );
    }

    await notify(
      {
        recipientId: post.posted_by,
        type: NotificationType.NEW_APPLICATION,
        message: `${name} applied to '${post.title}'`,
        link: `/posts/${postId}`,
        attachTo: { model: 'jobApplication', id: created.app_id },
      },
      tx
    );
    return created;
  });

  applicationLogger.info(
    { providerId: viewer.u_id, postId, appId: application.app_id, viaInvitation },
    'Application submitted'
  );
  return presentApplication(viewer, application);
};

export const updateApplication = async (viewer, appId, body) => {
  const app = await applicationRepo.findWithPost(appId);
  if (!app || relationToApplication(viewer, app) !== ACTORS.APPLICANT) {
    throw new NotFoundError('Application');
  }
  if (app.status !== ApplicationStatus.PENDING) {
    applicationLogger.warn(
      { providerId: viewer.u_id, appId, status: app.status },
      'Application edit blocked: application is not pending'
    );
    throw new AppError('Only pending applications can be edited', 409);
  }

  assertMilestonesStillValid(app, body);

  const { milestones, ...data } = body;
  const updated = await applicationRepo.updateWithMilestones(appId, { data, milestones });

  applicationLogger.info(
    { providerId: viewer.u_id, appId, fields: Object.keys(body) },
    'Application updated'
  );
  return presentApplication(viewer, updated);
};

// Status transitions & side effects
// Runs inside the status-change transaction, whoever triggered it (owner, applicant or admin override)
const SIDE_EFFECTS = Object.freeze({
  [ApplicationStatus.ACCEPTED]: async (app, { tx }) => {
    const contract = await contractRepo.create({ app_id: app.app_id }, tx);

    // First hire moves the post to IN_PROGRESS; other applications stay untouched (several hires per post)
    if (app.jobPost.status === JobPostStatus.OPEN) {
      assertTransition('jobPost', JobPostStatus.OPEN, JobPostStatus.IN_PROGRESS, ACTORS.SYSTEM);
      await postRepo.updateStatusGuarded(
        app.post_id,
        JobPostStatus.OPEN,
        JobPostStatus.IN_PROGRESS,
        tx
      );
    }

    await notify(
      {
        recipientId: app.provider_id,
        type: NotificationType.APPLICATION_STATUS,
        message: `Your application for '${app.jobPost.title}' was accepted`,
        link: `/contracts/${contract.c_id}`,
        attachTo: { model: 'jobApplication', id: app.app_id },
      },
      tx
    );
  },

  [ApplicationStatus.REJECTED]: (app, { reason, tx }) =>
    notify(
      {
        recipientId: app.provider_id,
        type: NotificationType.APPLICATION_STATUS,
        message: `Your application for '${app.jobPost.title}' was declined${reason ? `: ${reason}` : ''}`,
        link: `/applications/${app.app_id}`,
        attachTo: { model: 'jobApplication', id: app.app_id },
      },
      tx
    ),

  [ApplicationStatus.WITHDRAWN]: (app, { tx }) =>
    notify(
      {
        recipientId: app.jobPost.posted_by,
        type: NotificationType.APPLICATION_STATUS,
        message: `${providerDisplayName(app.provider)} withdrew their application for '${app.jobPost.title}'`,
        link: `/posts/${app.post_id}`,
        attachTo: { model: 'jobApplication', id: app.app_id },
      },
      tx
    ),
});

export const changeStatus = async (viewer, appId, { status, reason }) => {
  const app = await loadVisible(viewer, appId);

  const from = app.status;
  const actor = relationToApplication(viewer, app);
  assertTransition('application', from, status, actor);

  const isDecision = status === ApplicationStatus.ACCEPTED || status === ApplicationStatus.REJECTED;
  if (isDecision && !DECIDABLE_POST_STATUSES.includes(app.jobPost.status)) {
    applicationLogger.warn(
      { actorId: viewer.u_id, appId, postStatus: app.jobPost.status },
      'Application decision blocked: post is closed'
    );
    throw new AppError(
      'Applications can only be accepted or declined on open or in-progress posts',
      409
    );
  }

  const updated = await runInTransaction(async (tx) => {
    const count = await applicationRepo.updateStatusGuarded(appId, from, status, tx);
    if (count === 0) {
      applicationLogger.warn(
        { actorId: viewer.u_id, appId, from, to: status },
        'Concurrent application status change detected'
      );
      throw new AppError('Application status was changed by someone else, reload and try again', 409);
    }

    await SIDE_EFFECTS[status]?.(app, { reason, tx });
    return applicationRepo.findWithPost(appId, tx);
  });

  applicationLogger.info(
    { actorId: viewer.u_id, appId, postId: app.post_id, from, to: status },
    'Application status changed'
  );
  return presentApplication(viewer, updated);
};
