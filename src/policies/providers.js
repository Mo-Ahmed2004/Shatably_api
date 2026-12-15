import { JobPostStatus, ProviderDocStatus, UserStatus } from '@prisma/client';
import { ROLES } from '../utils/constants.js';
import { canStartChat } from './chats.js';

const isVerifiedProvider = (provider) => {
  const userStatus = provider?.user?.status ?? provider?.status;
  return (
    provider?.doc_status === ProviderDocStatus.APPROVED &&
    userStatus === UserStatus.ACTIVE
  );
};

// Relationship
export const relationToProvider = (viewer, provider) => {
  const providerId = provider?.u_id ?? provider?.user?.u_id;
  if (viewer?.u_id && viewer.u_id === providerId) return 'self';
  if (viewer?.role === ROLES.ADMIN) return 'admin';
  if (viewer?.role === ROLES.CLIENT) return 'client';
  if (viewer?.role === ROLES.PROVIDER) return 'provider';
  return 'none';
};

// Visibility & contact
export const canViewProvider = (viewer, provider) => {
  const rel = relationToProvider(viewer, provider);
  if (rel === 'self' || rel === 'admin') return true;

  return isVerifiedProvider(provider);
};

export const canSeeContact = (viewer, provider, { hasContract = false } = {}) => {
  const rel = relationToProvider(viewer, provider);
  if (rel === 'self' || rel === 'admin') return true;
  if (rel === 'client') return Boolean(hasContract);
  return false;
};

export const canViewDocs = (viewer) => viewer?.role === ROLES.ADMIN;

// Permissions & list scope
// ctx (optional, from `GET /providers?forPost=`): { forPostOwned, postStatus, alreadyInvited, alreadyApplied }
export const providerPermissions = (viewer, provider, ctx = {}) => {
  const rel = relationToProvider(viewer, provider);
  const providerId = provider?.u_id ?? provider?.user?.u_id;
  return {
    canEdit: rel === 'self',
    canVerify: rel === 'admin',
    canViewDocs: rel === 'admin',
    canInvite:
      Boolean(ctx.forPostOwned) &&
      ctx.postStatus === JobPostStatus.OPEN &&
      canViewProvider(viewer, provider) &&
      !ctx.alreadyInvited &&
      !ctx.alreadyApplied,
    canChat: canStartChat(
      viewer,
      { u_id: providerId, role: ROLES.PROVIDER },
      { providerVerified: isVerifiedProvider(provider) }
    ),
  };
};

export const providerScopeFor = (viewer) => {
  if (viewer?.role === ROLES.ADMIN) return {};
  return { onlyVisible: true };
};
