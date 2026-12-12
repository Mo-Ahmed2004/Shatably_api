import { ApplicationStatus, JobPostStatus } from '@prisma/client';
import { ACTORS, ROLES } from '../utils/constants.js';
import { allowedNextStatuses } from './transitions.js';

// Accepting / declining needs a post that is still being staffed (several hires per post are allowed)
export const DECIDABLE_POST_STATUSES = Object.freeze([JobPostStatus.OPEN, JobPostStatus.IN_PROGRESS]);

// Relationship (app.jobPost must be loaded: { posted_by, status })
export const relationToApplication = (viewer, app) => {
  if (viewer?.role === ROLES.ADMIN) return ACTORS.ADMIN;
  if (viewer?.role === ROLES.CLIENT && app?.jobPost?.posted_by === viewer.u_id) return ACTORS.OWNER;
  if (viewer?.role === ROLES.PROVIDER && app?.provider_id === viewer.u_id) return ACTORS.APPLICANT;
  return ACTORS.NONE;
};

// Visibility (false -> 404)
export const canViewApplication = (viewer, app) =>
  relationToApplication(viewer, app) !== ACTORS.NONE;

// Permissions (UI hints for the Accept / Decline / Withdraw / Edit buttons)
export const applicationPermissions = (viewer, app) => {
  const rel = relationToApplication(viewer, app);
  const next = allowedNextStatuses('application', app.status, rel);
  const decidable = DECIDABLE_POST_STATUSES.includes(app.jobPost?.status);
  const isPendingApplicant = rel === ACTORS.APPLICANT && app.status === ApplicationStatus.PENDING;

  return {
    canAccept: decidable && next.includes(ApplicationStatus.ACCEPTED),
    canDecline: decidable && next.includes(ApplicationStatus.REJECTED),
    canWithdraw: isPendingApplicant,
    canEdit: isPendingApplicant,
  };
};

// List scope (plain object). The scope always wins over user filters.
export const applicationScopeFor = (viewer) => {
  if (viewer?.role === ROLES.PROVIDER) return { providerId: viewer.u_id }; // my applications
  if (viewer?.role === ROLES.CLIENT) return { postedBy: viewer.u_id }; // applications on my posts
  return {}; // admin: all
};
