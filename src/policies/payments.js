import { PaymentStatus } from '@prisma/client';
import { ACTORS, ROLES } from '../utils/constants.js';
import { relationToContract } from './contracts.js';
import { allowedNextStatuses } from './transitions.js';

export const UPLOADABLE_PAYMENT_STATUSES = Object.freeze([
  PaymentStatus.UNPAID,
  PaymentStatus.REJECTED,
]);

const asContractView = (payment) =>
  payment ? { application: payment.milestone?.application } : null;

// Relationship
export const relationToPayment = (viewer, payment) =>
  relationToContract(viewer, asContractView(payment));

// Visibility & list scope
export const canViewPayment = (viewer, payment) =>
  relationToPayment(viewer, payment) !== ACTORS.NONE;

export const canViewProof = (viewer, payment) => {
  const rel = relationToPayment(viewer, payment);
  return rel === ACTORS.CLIENT || rel === ACTORS.ADMIN;
};

export const paymentScopeFor = (viewer) => {
  if (viewer?.role === ROLES.ADMIN) return {};
  if (viewer?.role === ROLES.CLIENT) return { clientId: viewer.u_id };
  if (viewer?.role === ROLES.PROVIDER) return { providerId: viewer.u_id };
  return { clientId: null };
};

// Permissions
export const paymentPermissions = (viewer, payment) => {
  const rel = relationToPayment(viewer, payment);
  const status = payment?.status;

  return {
    canUploadProof: rel === ACTORS.CLIENT && UPLOADABLE_PAYMENT_STATUSES.includes(status),
    canViewProof: canViewProof(viewer, payment) && Boolean(payment?.verification_img),
    allowedStatuses: allowedNextStatuses('payment', status, rel),
  };
};
