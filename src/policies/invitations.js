import { InvitationStatus, JobPostStatus } from '@prisma/client';
import { ACTORS, ROLES } from '../utils/constants.js';

// Relationship (inv.jobPost must be loaded: { posted_by, status })
export const relationToInvitation = (viewer, inv) => {
  if (viewer?.role === ROLES.ADMIN) return ACTORS.ADMIN;
  if (viewer?.role === ROLES.CLIENT && inv?.jobPost?.posted_by === viewer.u_id) return ACTORS.OWNER;
  if (viewer?.role === ROLES.PROVIDER && inv?.provider_id === viewer.u_id) return ACTORS.INVITEE;
  return ACTORS.NONE;
};

// Visibility (false -> 404)
export const canViewInvitation = (viewer, inv) => relationToInvitation(viewer, inv) !== ACTORS.NONE;

// Permissions (UI hints only). Accepting an invitation = applying, so the invitee's "accept" button is canApply,
// which also needs the post to still accept applications.
export const invitationPermissions = (viewer, inv) => {
  const rel = relationToInvitation(viewer, inv);
  const isPending = inv.status === InvitationStatus.PENDING;
  const isInvitee = rel === ACTORS.INVITEE;

  return {
    canDecline: isInvitee && isPending,
    canCancel: rel === ACTORS.OWNER && isPending,
    canApply: isInvitee && isPending && inv.jobPost?.status === JobPostStatus.OPEN,
  };
};

// List scope (plain object). The scope always wins over user filters.
export const invitationScopeFor = (viewer) => {
  if (viewer?.role === ROLES.PROVIDER) return { providerId: viewer.u_id }; // received
  if (viewer?.role === ROLES.CLIENT) return { postedBy: viewer.u_id }; // sent
  return {}; // admin: all
};
