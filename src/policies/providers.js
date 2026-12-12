import { ProviderDocStatus, UserStatus } from '@prisma/client';
import { ROLES } from '../utils/constants.js';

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

  const userStatus = provider?.user?.status ?? provider?.status;
  return (
    provider?.doc_status === ProviderDocStatus.APPROVED &&
    userStatus === UserStatus.ACTIVE
  );
};

export const canSeeContact = (viewer, provider, { hasContract = false } = {}) => {
  const rel = relationToProvider(viewer, provider);
  if (rel === 'self' || rel === 'admin') return true;
  if (rel === 'client') return Boolean(hasContract);
  return false;
};

export const canViewDocs = (viewer) => viewer?.role === ROLES.ADMIN;

// Permissions & list scope
export const providerPermissions = (viewer, provider) => {
  const rel = relationToProvider(viewer, provider);
  return {
    canEdit: rel === 'self',
    canVerify: rel === 'admin',
    canViewDocs: rel === 'admin',
  };
};

export const providerScopeFor = (viewer) => {
  if (viewer?.role === ROLES.ADMIN) return {};
  return { onlyVisible: true };
};
