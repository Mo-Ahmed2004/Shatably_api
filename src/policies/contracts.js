import { ContractStatus, PaymentStatus } from '@prisma/client';
import { ACTORS, ROLES } from '../utils/constants.js';
import { allowedNextStatuses } from './transitions.js';

const UPLOADABLE_PAYMENT_STATUSES = Object.freeze([
  PaymentStatus.UNPAID,
  PaymentStatus.REJECTED,
]);

// Relationship
export const relationToContract = (viewer, contract) => {
  if (!viewer || !contract) return ACTORS.NONE;
  if (viewer.role === ROLES.ADMIN) return ACTORS.ADMIN;
  if (viewer.u_id === contract.application?.jobPost?.posted_by) return ACTORS.CLIENT;
  if (viewer.u_id === contract.application?.provider_id) return ACTORS.PROVIDER;
  return ACTORS.NONE;
};

// Visibility & list scope
export const canViewContract = (viewer, contract) =>
  relationToContract(viewer, contract) !== ACTORS.NONE;

export const contractScopeFor = (viewer) => {
  if (viewer?.role === ROLES.ADMIN) return {};
  if (viewer?.role === ROLES.CLIENT) return { clientId: viewer.u_id };
  if (viewer?.role === ROLES.PROVIDER) return { providerId: viewer.u_id };
  return { clientId: null };
};

// Permissions
export const milestonePermissions = (viewer, contract, milestone) => {
  const rel = relationToContract(viewer, contract);
  const isActive = contract?.status === ContractStatus.ACTIVE;

  return {
    allowedStatuses: isActive ? allowedNextStatuses('milestone', milestone?.status, rel) : [],
    canUploadPayment:
      rel === ACTORS.CLIENT && UPLOADABLE_PAYMENT_STATUSES.includes(milestone?.payment?.status),
  };
};

// Phase 6 sets `canReview` using ctx (completed contract + client + no review yet)
export const contractPermissions = (viewer, contract, _ctx = {}) => {
  const rel = relationToContract(viewer, contract);
  return {
    canChangeStatus: rel === ACTORS.ADMIN && contract?.status === ContractStatus.ACTIVE,
    canChat: rel === ACTORS.CLIENT || rel === ACTORS.PROVIDER,
    canReview: false,
  };
};
