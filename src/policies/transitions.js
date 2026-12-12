import {
  JobPostStatus,
  ApplicationStatus,
  InvitationStatus,
  ContractStatus,
  MilestoneStatus,
  PaymentStatus,
  ReviewStatus,
  ProviderDocStatus,
  UserStatus,
} from '@prisma/client';
import { ACTORS } from '../utils/constants.js';
import { AppError } from '../utils/customError.js';

const { OWNER, APPLICANT, INVITEE, CLIENT, PROVIDER, ADMIN, SYSTEM } = ACTORS;

const deepFreeze = (obj) => {
  Object.values(obj).forEach((value) => {
    if (value && typeof value === 'object') deepFreeze(value);
  });
  return Object.freeze(obj);
};

export const TRANSITIONS = deepFreeze({
  jobPost: {
    [JobPostStatus.OPEN]: {
      [JobPostStatus.CANCELLED]: [OWNER],
      [JobPostStatus.IN_PROGRESS]: [SYSTEM],
      [JobPostStatus.BANNED]: [ADMIN],
    },
    [JobPostStatus.IN_PROGRESS]: {
      [JobPostStatus.COMPLETED]: [OWNER, SYSTEM],
      [JobPostStatus.CANCELLED]: [ADMIN],
      [JobPostStatus.BANNED]: [ADMIN],
    },
    [JobPostStatus.BANNED]: {
      [JobPostStatus.OPEN]: [ADMIN],
    },
  },
  application: {
    [ApplicationStatus.PENDING]: {
      [ApplicationStatus.ACCEPTED]: [OWNER, ADMIN],
      [ApplicationStatus.REJECTED]: [OWNER, ADMIN],
      [ApplicationStatus.WITHDRAWN]: [APPLICANT],
    },
  },
  invitation: {
    [InvitationStatus.PENDING]: {
      [InvitationStatus.ACCEPTED]: [SYSTEM], // only happens by applying
      [InvitationStatus.DECLINED]: [INVITEE],
    },
  },
  contract: {
    [ContractStatus.ACTIVE]: {
      [ContractStatus.COMPLETED]: [SYSTEM, ADMIN],
      [ContractStatus.TERMINATED]: [ADMIN],
    },
  },
  milestone: {
    [MilestoneStatus.PENDING]: {
      [MilestoneStatus.IN_PROGRESS]: [PROVIDER, ADMIN],
      [MilestoneStatus.SUBMITTED]: [PROVIDER, ADMIN],
    },
    [MilestoneStatus.IN_PROGRESS]: {
      [MilestoneStatus.SUBMITTED]: [PROVIDER, ADMIN],
    },
    [MilestoneStatus.SUBMITTED]: {
      [MilestoneStatus.COMPLETED]: [CLIENT, ADMIN],
      [MilestoneStatus.REJECTED]: [CLIENT, ADMIN],
    },
    [MilestoneStatus.REJECTED]: {
      [MilestoneStatus.IN_PROGRESS]: [PROVIDER, ADMIN],
      [MilestoneStatus.SUBMITTED]: [PROVIDER, ADMIN],
    },
  },
  payment: {
    [PaymentStatus.UNPAID]: {
      [PaymentStatus.PENDING_VERIFICATION]: [SYSTEM], // via upload
    },
    [PaymentStatus.PENDING_VERIFICATION]: {
      [PaymentStatus.COMPLETED]: [ADMIN],
      [PaymentStatus.REJECTED]: [ADMIN],
    },
    [PaymentStatus.REJECTED]: {
      [PaymentStatus.PENDING_VERIFICATION]: [SYSTEM], // re-upload
    },
    [PaymentStatus.COMPLETED]: {
      [PaymentStatus.REJECTED]: [ADMIN], // admin correction
    },
  },
  review: {
    [ReviewStatus.PUBLISHED]: { [ReviewStatus.UNPUBLISHED]: [ADMIN] },
    [ReviewStatus.UNPUBLISHED]: { [ReviewStatus.PUBLISHED]: [ADMIN] },
  },
  providerDocs: {
    [ProviderDocStatus.PENDING]: {
      [ProviderDocStatus.APPROVED]: [ADMIN],
      [ProviderDocStatus.REJECTED]: [ADMIN],
    },
    [ProviderDocStatus.APPROVED]: {
      [ProviderDocStatus.REJECTED]: [ADMIN],
    },
    [ProviderDocStatus.REJECTED]: {
      [ProviderDocStatus.APPROVED]: [ADMIN],
      [ProviderDocStatus.PENDING]: [SYSTEM], // new upload resets to PENDING
    },
  },
  user: {
    [UserStatus.ACTIVE]: { [UserStatus.SUSPENDED]: [ADMIN], [UserStatus.BANNED]: [ADMIN] },
    [UserStatus.SUSPENDED]: { [UserStatus.ACTIVE]: [ADMIN], [UserStatus.BANNED]: [ADMIN] },
    [UserStatus.BANNED]: { [UserStatus.ACTIVE]: [ADMIN] },
  },
});

const machineFor = (entity) => {
  const machine = TRANSITIONS[entity];
  if (!machine) throw new Error(`Unknown transition entity: ${entity}`);
  return machine;
};

// Statuses this actor may move the record to from `from` (used to build `permissions` for the frontend)
export const allowedNextStatuses = (entity, from, actor) =>
  Object.entries(machineFor(entity)[from] ?? {})
    .filter(([, actors]) => actors.includes(actor))
    .map(([to]) => to);

// Throws 409 for no-op / impossible transitions and 403 when the actor isn't allowed
export const assertTransition = (entity, from, to, actor) => {
  const machine = machineFor(entity);
  if (from === to) throw new AppError(`Already ${to}`, 409);
  const actors = machine[from]?.[to];
  if (!actors) throw new AppError(`Cannot change ${entity} from ${from} to ${to}`, 409);
  if (!actors.includes(actor)) {
    throw new AppError('You do not have permission to perform this action', 403);
  }
};
