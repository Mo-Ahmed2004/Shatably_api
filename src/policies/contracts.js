import { ContractStatus } from '@prisma/client';
import { ACTORS, ROLES } from '../utils/constants.js';
import { allowedNextStatuses } from './transitions.js';
import { paymentPermissions } from './payments.js';
import { canReviewContract } from './reviews.js';
import { canStartChat } from './chats.js';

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
  const paymentView = milestone?.payment
    ? {
        status: milestone.payment.status,
        verification_img: milestone.payment.verification_img ?? null,
        milestone: { application: contract?.application },
      }
    : null;

  return {
    allowedStatuses: isActive ? allowedNextStatuses('milestone', milestone?.status, rel) : [],
    canUploadPayment: paymentView ? paymentPermissions(viewer, paymentView).canUploadProof : false,
  };
};

// Phase 6 sets `canReview` using ctx (completed contract + client + no review yet)
export const contractPermissions = (viewer, contract, ctx = {}) => {
  const rel = relationToContract(viewer, contract);
  const target =
    rel === ACTORS.CLIENT
      ? { u_id: contract?.application?.provider_id, role: ROLES.PROVIDER }
      : rel === ACTORS.PROVIDER
        ? { u_id: contract?.application?.jobPost?.posted_by, role: ROLES.CLIENT }
        : null;

  return {
    canChangeStatus: rel === ACTORS.ADMIN && contract?.status === ContractStatus.ACTIVE,
        canChat: target
      ? canStartChat(viewer, target, {
          providerVerified: ctx.providerVerified ?? true,
          hasApplicationOrInvitation: true,
        })
      : false,
    canReview: canReviewContract(viewer, contract, { existingReview: contract?.review }),
  };
};
