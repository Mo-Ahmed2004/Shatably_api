import { ApplicationStatus, JobPostStatus, NotificationType } from '@prisma/client';
import * as postRepo from '../repositories/posts.js';
import * as applicationRepo from '../repositories/applications.js';
import * as invitationRepo from '../repositories/invitations.js';
import * as providerRepo from '../repositories/providers.js';
import { runInTransaction } from '../repositories/transaction.js';
import { notify, notifyMany } from './notifications.js';
import { presentApplication } from './applications.js';
import { presentInvitation } from './invitations.js';
import {
  relationToPost,
  canViewPost,
  postPermissions,
  postScopeFor,
  rankRecommended,
} from '../policies/posts.js';
import { assertTransition } from '../policies/transitions.js';
import { ACTORS, STORAGE, UPLOADS } from '../utils/constants.js';
import { AppError, NotFoundError } from '../utils/customError.js';
import { pageMeta } from '../utils/pagination.js';
import { saveFile, deleteFile, deleteFiles, publicUrl } from '../utils/storage.js';
import logger from '../utils/logger.js';

const postLogger = logger.child({ layer: 'service', module: 'posts' });

const PHOTO_LIMIT_MESSAGE = `A post can have at most ${UPLOADS.MAX_POST_PHOTOS} photos`;
const postLink = (postId) => `/posts/${postId}`;

// Formatting
// Photos are stored as object keys; responses expose a public URL computed at read time.
const formatPost = (post) => {
  const { client, photos = [], ...fields } = post;
  return {
    ...fields,
    client: client?.user ?? null,
    photos: photos.map(({ id, photo_url }) => ({ id, url: publicUrl(photo_url) })),
  };
};

// Uploads photos to the public bucket; on failure, removes what was already stored
const savePhotos = async (files) => {
  const keys = [];
  try {
    for (const file of files) {
      const { key } = await saveFile(file.buffer, {
        folder: STORAGE.FOLDERS.POST_PHOTOS,
        originalName: file.originalname,
        mimeType: file.mimetype,
        visibility: STORAGE.VISIBILITY.PUBLIC,
      });
      keys.push(key);
    }
    return keys;
  } catch (err) {
    await deleteFiles(keys, STORAGE.VISIBILITY.PUBLIC);
    throw err;
  }
};

// Loads a post the viewer owns and that is still OPEN (photo and edit flows)
const loadOwnOpenPost = async (viewer, postId, blockedMessage) => {
  const post = await postRepo.findById(postId);
  if (!post || relationToPost(viewer, post) !== ACTORS.OWNER) {
    throw new NotFoundError('Post'); // other clients must not learn the post exists
  }
  if (post.status !== JobPostStatus.OPEN) {
    postLogger.warn(
      { userId: viewer.u_id, postId, status: post.status },
      `Post change blocked: ${blockedMessage}`
    );
    throw new AppError(blockedMessage, 409);
  }
  return post;
};

// Queries
export const listPosts = async (viewer, query) => {
  const { status, ...filters } = query;
  const { items, total } = await postRepo.list({
    ...filters,
    ...postScopeFor(viewer, { status }),
  });

  return { items: items.map(formatPost), meta: pageMeta(query, total) };
};

export const listRecommended = async (viewer) => {
  const provider = await providerRepo.findProfileById(viewer.u_id);
  if (!provider) throw new NotFoundError('Provider');

  const trades = provider.trades.map(({ trade }) => trade);
  if (trades.length === 0) {
    postLogger.debug({ providerId: viewer.u_id }, 'No trades set: no recommended posts');
    return { items: [] };
  }

  const applied = await applicationRepo.listPostIdsForProvider(viewer.u_id);
  const candidates = await postRepo.listOpenByTrades({
    trades,
    excludePostIds: applied.map(({ post_id }) => post_id),
  });

  const ranked = rankRecommended(candidates, { trades, city: provider.user?.city });
  postLogger.debug(
    { providerId: viewer.u_id, candidates: candidates.length, returned: ranked.length },
    'Recommended posts computed'
  );
  return { items: ranked.map(formatPost) };
};

export const getPost = async (viewer, postId) => {
  const post = await postRepo.findById(postId);
  if (!post) throw new NotFoundError('Post');

  const rel = relationToPost(viewer, post);
  const ctx = {};

  if (rel === ACTORS.PROVIDER) {
    [ctx.myApplication, ctx.myInvitation, ctx.providerVerified] = await Promise.all([
      applicationRepo.findByPostAndProvider(postId, viewer.u_id),
      invitationRepo.findByPostAndProvider(postId, viewer.u_id),
      providerRepo.isVerified(viewer.u_id),
    ]);
  }
  let applications = [];
  let invitations = [];
  if (rel === ACTORS.OWNER || rel === ACTORS.ADMIN) {
    [applications, invitations] = await Promise.all([
      applicationRepo.listForPost(postId),
      invitationRepo.listForPost(postId),
    ]);
    ctx.hasAccepted = applications.some((app) => app.status === ApplicationStatus.ACCEPTED);
  }

  if (!canViewPost(viewer, post, ctx)) {
    postLogger.debug({ userId: viewer.u_id, postId, rel }, 'Post hidden from viewer');
    throw new NotFoundError('Post');
  }

  const data = { post: formatPost(post), permissions: postPermissions(viewer, post, ctx) };

  // Same screen for everyone (main plan §8.1): owner/admin get the hiring lists, a provider only their own rows
  if (rel === ACTORS.OWNER || rel === ACTORS.ADMIN) {
    data.applications = applications.map((app) => presentApplication(viewer, app));
    data.invitations = invitations.map((inv) => presentInvitation(viewer, inv));
  } else {
    data.myApplication = ctx.myApplication ? presentApplication(viewer, ctx.myApplication) : null;
    data.myInvitation = ctx.myInvitation ? presentInvitation(viewer, ctx.myInvitation) : null;
  }
  return data;
};

// Mutations
export const createPost = async (viewer, body, files = []) => {
  if (files.length > UPLOADS.MAX_POST_PHOTOS) {
    throw new AppError(PHOTO_LIMIT_MESSAGE, 400);
  }

  const { trades, ...data } = body;
  const keys = await savePhotos(files);

  try {
    const post = await postRepo.create({
      posted_by: viewer.u_id,
      data,
      trades,
      photoUrls: keys,
    });

    postLogger.info({ userId: viewer.u_id, postId: post.post_id }, 'Job post created');
    return formatPost(post);
  } catch (err) {
    await deleteFiles(keys, STORAGE.VISIBILITY.PUBLIC);
    throw err;
  }
};

export const updatePost = async (viewer, postId, body) => {
  const post = await loadOwnOpenPost(viewer, postId, 'Only open posts can be edited');

  if ((await applicationRepo.countAcceptedForPost(postId)) > 0) {
    postLogger.warn(
      { userId: viewer.u_id, postId },
      'Post edit blocked: post has an accepted application'
    );
    throw new AppError('Posts with an accepted application cannot be edited', 409);
  }

  const { trades, ...data } = body;
  const updated = await postRepo.update(post.post_id, { data, trades });

  postLogger.info(
    { userId: viewer.u_id, postId, fields: Object.keys(body) },
    'Job post updated'
  );
  return formatPost(updated);
};

export const addPhotos = async (viewer, postId, files = []) => {
  if (files.length === 0) {
    throw new AppError('Upload at least one photo', 400);
  }

  await loadOwnOpenPost(viewer, postId, 'Photos can only be added to open posts');

  const existing = await postRepo.countPhotos(postId);
  if (existing + files.length > UPLOADS.MAX_POST_PHOTOS) {
    postLogger.warn(
      { userId: viewer.u_id, postId, existing, adding: files.length },
      'Photo upload blocked: photo limit reached'
    );
    throw new AppError(PHOTO_LIMIT_MESSAGE, 409);
  }

  const keys = await savePhotos(files);
  try {
    await postRepo.addPhotos(postId, keys);
  } catch (err) {
    await deleteFiles(keys, STORAGE.VISIBILITY.PUBLIC);
    throw err;
  }

  postLogger.info({ userId: viewer.u_id, postId, count: keys.length }, 'Post photos added');
  return formatPost(await postRepo.findById(postId));
};

export const deletePhoto = async (viewer, postId, photoId) => {
  await loadOwnOpenPost(viewer, postId, 'Photos can only be removed from open posts');

  const photo = await postRepo.findPhoto(photoId);
  if (!photo || photo.post_id !== postId) throw new NotFoundError('Photo');

  await postRepo.deletePhoto(photoId);
  await deleteFile(photo.photo_url, STORAGE.VISIBILITY.PUBLIC);

  postLogger.info({ userId: viewer.u_id, postId, photoId }, 'Post photo deleted');
};

// Status transitions & side effects
// Rejects pending applications and deletes pending invitations, notifying every affected provider.
const closePendingHiring = async (post, applicantMessage, tx) => {
  const applications = await applicationRepo.listPendingForPost(post.post_id, tx);
  await applicationRepo.rejectPendingForPost(post.post_id, tx);
  await notifyMany(
    applications.map(({ provider_id }) => ({
      recipientId: provider_id,
      type: NotificationType.APPLICATION_STATUS,
      message: applicantMessage,
      link: postLink(post.post_id),
    })),
    tx
  );

  const invitations = await invitationRepo.listPendingForPost(post.post_id, tx);
  await invitationRepo.deletePendingForPost(post.post_id, tx);
  await notifyMany(
    invitations.map(({ provider_id }) => ({
      recipientId: provider_id,
      type: NotificationType.INVITATION_STATUS,
      message: `Your invitation to '${post.title}' was withdrawn because the post was closed`,
    })),
    tx
  );
};

// Runs inside the status-change transaction, no matter who triggered the change
const SIDE_EFFECTS = Object.freeze({
  [JobPostStatus.CANCELLED]: (post, { tx }) =>
    closePendingHiring(post, `The post '${post.title}' was cancelled`, tx),

  [JobPostStatus.BANNED]: async (post, { reason, tx }) => {
    await closePendingHiring(post, `The post '${post.title}' was removed by an administrator`, tx);
    await notify(
      {
        recipientId: post.posted_by,
        type: NotificationType.POST_STATUS,
        message: `Your post '${post.title}' was banned by an administrator${reason ? `: ${reason}` : ''}`,
        link: postLink(post.post_id),
      },
      tx
    );
  },

  [JobPostStatus.OPEN]: (post, { tx }) =>
    notify(
      {
        recipientId: post.posted_by,
        type: NotificationType.POST_STATUS,
        message: `Your post '${post.title}' was re-opened by an administrator`,
        link: postLink(post.post_id),
      },
      tx
    ),
});

export const changeStatus = async (viewer, postId, { status, reason }) => {
  const post = await postRepo.findById(postId);
  if (!post || !canViewPost(viewer, post)) throw new NotFoundError('Post');

  const from = post.status;
  const actor = relationToPost(viewer, post);
  assertTransition('jobPost', from, status, actor);

  const updated = await runInTransaction(async (tx) => {
    const { count } = await postRepo.updateStatusGuarded(postId, from, status, tx);
    if (count === 0) {
      postLogger.warn(
        { actorId: viewer.u_id, postId, from, to: status },
        'Concurrent post status change detected'
      );
      throw new AppError('Post status was changed by someone else, reload and try again', 409);
    }

    await SIDE_EFFECTS[status]?.(post, { viewer, reason, tx });
    return postRepo.findById(postId, tx);
  });

  postLogger.info({ actorId: viewer.u_id, postId, from, to: status }, 'Post status changed');
  return formatPost(updated);
};
