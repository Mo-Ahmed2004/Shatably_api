import { ApplicationStatus, JobPostStatus } from '@prisma/client';
import { ACTORS, RECOMMENDED_POSTS_LIMIT, ROLES } from '../utils/constants.js';
import { allowedNextStatuses } from './transitions.js';

// Relationship
export const relationToPost = (viewer, post) => {
  if (viewer?.role === ROLES.ADMIN) return ACTORS.ADMIN;
  if (viewer?.role === ROLES.CLIENT && post?.posted_by === viewer.u_id) return ACTORS.OWNER;
  if (viewer?.role === ROLES.PROVIDER) return ACTORS.PROVIDER;
  return ACTORS.NONE;
};

// Visibility (false -> 404, we never confirm a hidden post exists)
export const canViewPost = (viewer, post, { myApplication, myInvitation } = {}) => {
  const rel = relationToPost(viewer, post);
  if (rel === ACTORS.ADMIN || rel === ACTORS.OWNER) return true;
  if (rel === ACTORS.PROVIDER) {
    return post.status === JobPostStatus.OPEN || Boolean(myApplication || myInvitation);
  }
  return false;
};

// Permissions (UI hints only; every action is still enforced by the service)
export const postPermissions = (
  viewer,
  post,
  { myApplication, providerVerified, hasAccepted } = {}
) => {
  const rel = relationToPost(viewer, post);
  const isOwner = rel === ACTORS.OWNER;
  const isProvider = rel === ACTORS.PROVIDER;
  const isOpen = post.status === JobPostStatus.OPEN;

  return {
    canEdit: isOwner && isOpen && !hasAccepted,
    canInvite: isOwner && isOpen,
    canAddPhotos: isOwner && isOpen,
    canViewApplications: isOwner || rel === ACTORS.ADMIN,
    canApply: isProvider && isOpen && !myApplication && Boolean(providerVerified),
    canWithdraw: isProvider && myApplication?.status === ApplicationStatus.PENDING,
    allowedStatuses: allowedNextStatuses('jobPost', post.status, rel),
  };
};

// List scope (plain object, not Prisma syntax). The scope always wins over user filters.
// `status` is an admin-only filter (Posts tab); other roles never get to choose statuses.
export const postScopeFor = (viewer, { status } = {}) => {
  if (viewer?.role === ROLES.CLIENT) return { postedBy: viewer.u_id }; // "My posts"
  if (viewer?.role === ROLES.PROVIDER) return { statuses: [JobPostStatus.OPEN] }; // job search
  return status ? { statuses: [status] } : {}; // admin: everything
};

// Recommendations (pure ranking)
// +1 per matching trade, +2 when the post's location contains the provider's city, then newest first.
const recommendationScore = (post, { trades = [], city }) => {
  const providerTrades = new Set(trades);
  const tradeMatches = (post.trades ?? []).filter((t) => providerTrades.has(t.type)).length;
  const needle = city?.trim().toLowerCase();
  const sameCity = Boolean(needle) && (post.location ?? '').toLowerCase().includes(needle);
  return tradeMatches + (sameCity ? 2 : 0);
};

export const rankRecommended = (posts, provider) =>
  posts
    .map((post) => ({ post, score: recommendationScore(post, provider) }))
    .sort(
      (a, b) =>
        b.score - a.score || new Date(b.post.created_at) - new Date(a.post.created_at)
    )
    .slice(0, RECOMMENDED_POSTS_LIMIT)
    .map(({ post }) => post);
