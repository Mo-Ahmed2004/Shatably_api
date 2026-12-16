import { NotificationType, PaymentStatus } from '@prisma/client';
import * as paymentRepo from '../repositories/payments.js';
import { runInTransaction } from '../repositories/transaction.js';
import { notify } from './notifications.js';
import {
  UPLOADABLE_PAYMENT_STATUSES,
  relationToPayment,
  canViewPayment,
  canViewProof,
  paymentPermissions,
  paymentScopeFor,
} from '../policies/payments.js';
import { assertTransition } from '../policies/transitions.js';
import { ACTORS, STORAGE } from '../utils/constants.js';
import { AppError, NotFoundError } from '../utils/customError.js';
import { feeAmount, totalAmount, formatMoney } from '../utils/money.js';
import { pageMeta } from '../utils/pagination.js';
import { saveFile, deleteFile, signedReadUrl } from '../utils/storage.js';
import logger from '../utils/logger.js';

const paymentLogger = logger.child({ layer: 'service', module: 'payments' });

// Formatting
const formatPaymentItem = (viewer, payment) => {
  const { milestone } = payment;
  const { application } = milestone;

  return {
    p_id: payment.p_id,
    status: payment.status,
    created_at: payment.created_at,
    fee_percent: formatMoney(payment.fee_percent),
    fee_amount: formatMoney(feeAmount(milestone.amount, payment.fee_percent)),
    total_amount: formatMoney(totalAmount(milestone.amount, payment.fee_percent)),
    hasProof: Boolean(payment.verification_img),
    contract_id: application.contract?.c_id ?? null,
    post: {
      post_id: application.jobPost.post_id,
      title: application.jobPost.title,
    },
    milestone: {
      m_id: milestone.m_id,
      title: milestone.title,
      amount: formatMoney(milestone.amount),
    },
    permissions: paymentPermissions(viewer, payment),
  };
};

// Queries
export const listPayments = async (viewer, query) => {
  const scope = paymentScopeFor(viewer);
  if (scope.clientId === null) {
    return { items: [], meta: pageMeta(query, 0) };
  }

  const { items, total } = await paymentRepo.list({
    ...query,
    ...scope,
  });

  return {
    items: items.map((item) => formatPaymentItem(viewer, item)),
    meta: pageMeta(query, total),
  };
};

export const getProofFile = async (viewer, paymentId) => {
  const payment = await paymentRepo.findById(paymentId);
  if (!payment || !canViewProof(viewer, payment)) {
    throw new NotFoundError('Payment');
  }
  if (!payment.verification_img) {
    throw new NotFoundError('Payment proof');
  }

  paymentLogger.debug(
    { viewerId: viewer.u_id, paymentId },
    'Generated signed read URL for payment proof'
  );
  return signedReadUrl(payment.verification_img);
};

// Mutations
export const uploadProof = async (viewer, paymentId, file) => {
  if (!file) {
    throw new AppError('Upload one proof-of-payment image', 400);
  }

  const payment = await paymentRepo.findById(paymentId);
  if (!payment || !canViewPayment(viewer, payment)) {
    throw new NotFoundError('Payment');
  }

  if (relationToPayment(viewer, payment) !== ACTORS.CLIENT) {
    paymentLogger.warn(
      { userId: viewer.u_id, paymentId },
      'Payment proof upload blocked: viewer is not the contract client'
    );
    throw new AppError('Only the client can upload payment proof', 403);
  }

  if (!UPLOADABLE_PAYMENT_STATUSES.includes(payment.status)) {
    paymentLogger.warn(
      { clientId: viewer.u_id, paymentId, status: payment.status },
      'Payment proof upload blocked: payment is not unpaid or rejected'
    );
    throw new AppError('Proof can only be uploaded for unpaid or rejected payments', 409);
  }

  assertTransition('payment', payment.status, PaymentStatus.PENDING_VERIFICATION, ACTORS.SYSTEM);

  const { key } = await saveFile(file.buffer, {
    folder: STORAGE.FOLDERS.PAYMENT_PROOFS,
    originalName: file.originalname,
    mimeType: file.mimetype,
    visibility: STORAGE.VISIBILITY.PRIVATE,
  });

  let updated;
  try {
    updated = await paymentRepo.setProofGuarded(paymentId, UPLOADABLE_PAYMENT_STATUSES, key);
  } catch (err) {
    await deleteFile(key, STORAGE.VISIBILITY.PRIVATE);
    throw err;
  }

  if (updated.count === 0) {
    await deleteFile(key, STORAGE.VISIBILITY.PRIVATE);
    paymentLogger.warn(
      { clientId: viewer.u_id, paymentId, from: payment.status },
      'Concurrent payment status change detected during proof upload'
    );
    throw new AppError('Payment status was changed by someone else, reload and try again', 409);
  }

  if (payment.verification_img) {
    await deleteFile(payment.verification_img, STORAGE.VISIBILITY.PRIVATE);
  }

  paymentLogger.info({ clientId: viewer.u_id, paymentId }, 'Payment proof uploaded');

  return {
    payment: formatPaymentItem(viewer, {
      ...payment,
      status: PaymentStatus.PENDING_VERIFICATION,
      verification_img: key,
    }),
  };
};

// Status transitions & side effects
const REVIEW_EFFECTS = Object.freeze({
  [PaymentStatus.COMPLETED]: async ({ payment, clientId, providerId, amount, total, link, tx }) => {
    const title = payment.milestone.title;

    await notify(
      {
        recipientId: clientId,
        type: NotificationType.PAYMENT_STATUS,
        message: `Your payment of ${total} for '${title}' was verified`,
        link,
        attachTo: { model: 'payment', id: payment.p_id },
      },
      tx
    );

    await notify(
      {
        recipientId: providerId,
        type: NotificationType.PAYMENT_STATUS,
        message: `Payment for '${title}' was received; the platform will pay you ${amount}`,
        link,
      },
      tx
    );
  },

  [PaymentStatus.REJECTED]: async ({ payment, from, reason, clientId, providerId, link, tx }) => {
    const title = payment.milestone.title;

    await notify(
      {
        recipientId: clientId,
        type: NotificationType.PAYMENT_STATUS,
        message: `Your payment for '${title}' was rejected: ${reason}. Please upload a new proof`,
        link,
        attachTo: { model: 'payment', id: payment.p_id },
      },
      tx
    );

    if (from === PaymentStatus.COMPLETED) {
      await notify(
        {
          recipientId: providerId,
          type: NotificationType.PAYMENT_STATUS,
          message: `Payment for '${title}' is no longer confirmed and requires re-verification`,
          link,
        },
        tx
      );
    }
  },
});

export const reviewPayment = async (viewer, paymentId, { status, reason }) => {
  const payment = await paymentRepo.findById(paymentId);
  if (!payment) {
    throw new NotFoundError('Payment');
  }

  const from = payment.status;
  assertTransition('payment', from, status, ACTORS.ADMIN);

  const { milestone } = payment;
  const { application } = milestone;
  const clientId = application.jobPost.posted_by;
  const providerId = application.provider_id;
  const contractId = application.contract?.c_id;
  const link = contractId ? `/contracts/${contractId}` : '/payments';
  const amount = formatMoney(milestone.amount);
  const total = formatMoney(totalAmount(milestone.amount, payment.fee_percent));
  const approvedByAdminId = status === PaymentStatus.COMPLETED ? viewer.u_id : null;
  // Financial stats count revenue by this date; a correction (COMPLETED -> REJECTED) clears it
  const paidAt = status === PaymentStatus.COMPLETED ? new Date() : null;

  await runInTransaction(async (tx) => {
    const { count } = await paymentRepo.reviewGuarded(
      paymentId,
      from,
      { status, approved_by_admin_id: approvedByAdminId, paid_at: paidAt },
      tx
    );

    if (count === 0) {
      paymentLogger.warn(
        { adminId: viewer.u_id, paymentId, from, to: status },
        'Concurrent payment status change detected during admin review'
      );
      throw new AppError('Payment status was changed by someone else, reload and try again', 409);
    }

    const effect = REVIEW_EFFECTS[status];
    if (effect) {
      await effect({ payment, from, reason, clientId, providerId, amount, total, link, tx });
    }
  });

  paymentLogger.info({ adminId: viewer.u_id, paymentId, from, to: status }, 'Payment reviewed');

  return {
    payment: formatPaymentItem(viewer, {
      ...payment,
      status,
      approved_by_admin_id: approvedByAdminId,
    }),
  };
};
