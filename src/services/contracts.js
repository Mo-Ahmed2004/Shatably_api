import {
  ContractStatus,
  JobPostStatus,
  MilestoneStatus,
  NotificationType,
} from '@prisma/client';
import * as contractRepo from '../repositories/contracts.js';
import * as milestoneRepo from '../repositories/milestones.js';
import * as paymentRepo from '../repositories/payments.js';
import * as postRepo from '../repositories/posts.js';
import { runInTransaction } from '../repositories/transaction.js';
import { notify, notifyMany } from './notifications.js';
import { formatReview } from './reviews.js';
import {
  relationToContract,
  canViewContract,
  contractScopeFor,
  milestonePermissions,
  contractPermissions,
} from '../policies/contracts.js';
import { canViewReview } from '../policies/reviews.js';
import { assertTransition } from '../policies/transitions.js';
import { ACTORS, PLATFORM_FEE_PERCENT, ROLES } from '../utils/constants.js';
import { AppError, NotFoundError } from '../utils/customError.js';
import { feeAmount, totalAmount, formatMoney } from '../utils/money.js';
import { pageMeta } from '../utils/pagination.js';
import logger from '../utils/logger.js';

const contractLogger = logger.child({ layer: 'service', module: 'contracts' });

// Formatting
const displayName = (user) => [user?.fname, user?.lname].filter(Boolean).join(' ');

const formatParty = (user, role, { includeContact = false } = {}) => {
  if (!user) return null;
  return {
    u_id: user.u_id,
    name: displayName(user),
    role,
    ...(includeContact ? { phone_num: user.phone_num, email: user.email } : {}),
  };
};

// Client sees provider as `counterpart`; provider sees client as `counterpart`; admin sees both.
const buildParties = (rel, contract, { includeContact = false } = {}) => {
  const clientUser = contract.application?.jobPost?.client?.user;
  const providerUser = contract.application?.provider?.user;

  if (rel === ACTORS.CLIENT) {
    return { counterpart: formatParty(providerUser, ROLES.PROVIDER, { includeContact }) };
  }
  if (rel === ACTORS.PROVIDER) {
    return { counterpart: formatParty(clientUser, ROLES.CLIENT, { includeContact }) };
  }
  return {
    client: formatParty(clientUser, ROLES.CLIENT, { includeContact }),
    provider: formatParty(providerUser, ROLES.PROVIDER, { includeContact }),
  };
};

const formatPaymentSummary = (milestone) => {
  if (milestone.status !== MilestoneStatus.COMPLETED || !milestone.payment) return null;
  const { payment } = milestone;
  return {
    p_id: payment.p_id,
    status: payment.status,
    fee_amount: formatMoney(feeAmount(milestone.amount, payment.fee_percent)),
    total_amount: formatMoney(totalAmount(milestone.amount, payment.fee_percent)),
  };
};

const formatMilestoneView = (viewer, contract, milestone) => ({
  m_id: milestone.m_id,
  title: milestone.title,
  description: milestone.description ?? null,
  amount: formatMoney(milestone.amount),
  due_date: milestone.due_date,
  status: milestone.status,
  payment: formatPaymentSummary(milestone),
  permissions: milestonePermissions(viewer, contract, milestone),
});

const formatContractListItem = (viewer, contract) => {
  const rel = relationToContract(viewer, contract);
  const { application } = contract;
  const milestones = application.milestones ?? [];
  const completed = milestones.filter((m) => m.status === MilestoneStatus.COMPLETED).length;

  return {
    c_id: contract.c_id,
    status: contract.status,
    created_at: contract.created_at,
    post: {
      post_id: application.jobPost.post_id,
      title: application.jobPost.title,
    },
    ...buildParties(rel, contract, { includeContact: false }),
    progress: {
      completed,
      total: milestones.length,
    },
  };
};

// An unpublished review is shown to the client and admins, never to the provider
const formatContractReview = (viewer, contract) => {
  if (!contract.review) return null;
  const review = { ...contract.review, contract };
  return canViewReview(viewer, review) ? formatReview(viewer, review) : null;
};

const formatContractDetails = (viewer, contract) => {
  const rel = relationToContract(viewer, contract);
  const { application } = contract;
  const { jobPost } = application;

  return {
    contract: {
      c_id: contract.c_id,
      status: contract.status,
      created_at: contract.created_at,
    },
    post: {
      post_id: jobPost.post_id,
      title: jobPost.title,
    },
    ...buildParties(rel, contract, { includeContact: true }),
    application: {
      app_id: application.app_id,
      bid: formatMoney(application.bid),
      start_date: application.start_date,
      duration: application.duration,
    },
    milestones: application.milestones.map((m) => formatMilestoneView(viewer, contract, m)),
    review: formatContractReview(viewer, contract),
    permissions: contractPermissions(viewer, contract),
  };
};

// Queries
export const listContracts = async (viewer, query) => {
  const scope = contractScopeFor(viewer);
  const { items, total } = await contractRepo.list({
    ...query,
    ...scope,
  });

  return {
    items: items.map((item) => formatContractListItem(viewer, item)),
    meta: pageMeta(query, total),
  };
};

export const getContract = async (viewer, contractId) => {
  const contract = await contractRepo.findDetails(contractId);
  if (!contract || !canViewContract(viewer, contract)) {
    throw new NotFoundError('Contract');
  }

  return formatContractDetails(viewer, contract);
};

// Status transitions & side effects
const completePostIfDone = async (post, tx) => {
  if (post.status !== JobPostStatus.IN_PROGRESS) return false;

  const remainingContracts = await contractRepo.countActiveOrIncompleteForPost(post.post_id, tx);
  if (remainingContracts !== 0) return false;

  assertTransition('jobPost', JobPostStatus.IN_PROGRESS, JobPostStatus.COMPLETED, ACTORS.SYSTEM);
  const { count } = await postRepo.updateStatusGuarded(
    post.post_id,
    JobPostStatus.IN_PROGRESS,
    JobPostStatus.COMPLETED,
    tx
  );
  return count > 0;
};

export const changeContractStatus = async (viewer, contractId, { status }) => {
  const contract = await contractRepo.findDetails(contractId);
  if (!contract) throw new NotFoundError('Contract');

  const from = contract.status;
  assertTransition('contract', from, status, ACTORS.ADMIN);

  const post = contract.application.jobPost;
  const providerId = contract.application.provider_id;
  const message = `Contract for '${post.title}' was marked ${status}`;
  const link = `/contracts/${contractId}`;

  const updated = await runInTransaction(async (tx) => {
    const { count } = await contractRepo.updateStatusGuarded(contractId, from, status, tx);
    if (count === 0) {
      contractLogger.warn(
        { adminId: viewer.u_id, contractId, from, to: status },
        'Concurrent contract status change detected'
      );
      throw new AppError('Contract status was changed by someone else, reload and try again', 409);
    }

    if (status === ContractStatus.COMPLETED) {
      await completePostIfDone(post, tx);
    }

    await notifyMany(
      [
        { recipientId: post.posted_by, type: NotificationType.POST_STATUS, message, link },
        { recipientId: providerId, type: NotificationType.POST_STATUS, message, link },
      ],
      tx
    );

    return contractRepo.findDetails(contractId, tx);
  });

  contractLogger.info({ adminId: viewer.u_id, contractId, from, to: status }, 'Contract status changed');
  return formatContractDetails(viewer, updated);
};

const MILESTONE_EFFECTS = Object.freeze({
  [MilestoneStatus.IN_PROGRESS]: async ({ contract, milestone, tx }) => {
    const post = contract.application.jobPost;
    await notify(
      {
        recipientId: post.posted_by,
        type: NotificationType.MILESTONE_STATUS,
        message: `Milestone '${milestone.title}' for '${post.title}' is now in progress`,
        link: `/contracts/${contract.c_id}`,
        attachTo: { model: 'milestone', id: milestone.m_id },
      },
      tx
    );
    return { contractStatus: contract.status, payment: null };
  },

  [MilestoneStatus.SUBMITTED]: async ({ contract, milestone, tx }) => {
    const post = contract.application.jobPost;
    await notify(
      {
        recipientId: post.posted_by,
        type: NotificationType.MILESTONE_STATUS,
        message: `Milestone '${milestone.title}' for '${post.title}' was submitted for confirmation`,
        link: `/contracts/${contract.c_id}`,
        attachTo: { model: 'milestone', id: milestone.m_id },
      },
      tx
    );
    return { contractStatus: contract.status, payment: null };
  },

  [MilestoneStatus.REJECTED]: async ({ contract, milestone, tx }) => {
    const post = contract.application.jobPost;
    await notify(
      {
        recipientId: contract.application.provider_id,
        type: NotificationType.MILESTONE_STATUS,
        message: `Milestone '${milestone.title}' for '${post.title}' was rejected`,
        link: `/contracts/${contract.c_id}`,
        attachTo: { model: 'milestone', id: milestone.m_id },
      },
      tx
    );
    return { contractStatus: contract.status, payment: null };
  },

  [MilestoneStatus.COMPLETED]: async ({ contract, milestone, tx }) => {
    const appId = contract.app_id ?? contract.application.app_id;
    const post = contract.application.jobPost;
    const providerId = contract.application.provider_id;
    const link = `/contracts/${contract.c_id}`;

    const payment = await paymentRepo.create(
      { milestone_id: milestone.m_id, fee_percent: PLATFORM_FEE_PERCENT },
      tx
    );

    const total = formatMoney(totalAmount(milestone.amount, payment.fee_percent));

    await notify(
      {
        recipientId: providerId,
        type: NotificationType.MILESTONE_STATUS,
        message: `Milestone '${milestone.title}' for '${post.title}' was confirmed as completed`,
        link,
        attachTo: { model: 'milestone', id: milestone.m_id },
      },
      tx
    );

    await notify(
      {
        recipientId: post.posted_by,
        type: NotificationType.PAYMENT_STATUS,
        message: `Payment of ${total} due for milestone '${milestone.title}'`,
        link,
        attachTo: { model: 'payment', id: payment.p_id },
      },
      tx
    );

    let contractStatus = contract.status;
    const remainingMilestones = await milestoneRepo.countNotCompleted(appId, tx);
    if (remainingMilestones === 0) {
      assertTransition('contract', ContractStatus.ACTIVE, ContractStatus.COMPLETED, ACTORS.SYSTEM);
      const { count } = await contractRepo.updateStatusGuarded(
        contract.c_id,
        ContractStatus.ACTIVE,
        ContractStatus.COMPLETED,
        tx
      );

      if (count > 0) {
        contractStatus = ContractStatus.COMPLETED;
        await notifyMany(
          [
            {
              recipientId: post.posted_by,
              type: NotificationType.POST_STATUS,
              message: `Contract for '${post.title}' is now completed. You can now leave a review`,
              link,
            },
            {
              recipientId: providerId,
              type: NotificationType.POST_STATUS,
              message: `Contract for '${post.title}' is now completed`,
              link,
            },
          ],
          tx
        );

        await completePostIfDone(post, tx);
      }
    }

    return { contractStatus, payment };
  },
});

export const changeMilestoneStatus = async (viewer, contractId, milestoneId, { status }) => {
  const contract = await contractRepo.findDetails(contractId);
  if (!contract || !canViewContract(viewer, contract)) {
    throw new NotFoundError('Contract');
  }

  const appId = contract.app_id ?? contract.application.app_id;
  const milestone = await milestoneRepo.findById(milestoneId);
  if (!milestone || milestone.app_id !== appId) {
    throw new NotFoundError('Milestone');
  }

  if (contract.status !== ContractStatus.ACTIVE) {
    contractLogger.warn(
      { actorId: viewer.u_id, contractId, milestoneId, contractStatus: contract.status },
      'Milestone status change blocked: contract is not active'
    );
    throw new AppError('Milestones can only change while the contract is active', 409);
  }

  const actor = relationToContract(viewer, contract);
  const from = milestone.status;
  assertTransition('milestone', from, status, actor);

  const result = await runInTransaction(async (tx) => {
    const { count } = await milestoneRepo.updateStatusGuarded(milestoneId, from, status, tx);
    if (count === 0) {
      contractLogger.warn(
        { actorId: viewer.u_id, contractId, milestoneId, from, to: status },
        'Concurrent milestone status change detected'
      );
      throw new AppError(
        'Milestone status was changed by someone else, reload and try again',
        409
      );
    }

    const effect = MILESTONE_EFFECTS[status];
    const { contractStatus, payment } = effect
      ? await effect({ contract, milestone, tx })
      : { contractStatus: contract.status, payment: null };

    const updatedContract = { ...contract, status: contractStatus };
    const updatedMilestone = { ...milestone, status, payment: payment ?? milestone.payment ?? null };

    return {
      milestone: formatMilestoneView(viewer, updatedContract, updatedMilestone),
      contract: { status: contractStatus },
    };
  });

  contractLogger.info(
    { actorId: viewer.u_id, contractId, milestoneId, from, to: status },
    'Milestone status changed'
  );
  return result;
};
