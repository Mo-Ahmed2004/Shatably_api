import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { NotificationType, PaymentStatus, Prisma } from '@prisma/client';
import { ROLES, STORAGE } from '../../src/utils/constants.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const mockPaymentRepo = {
  findById: mock.fn(),
  list: mock.fn(),
  setProofGuarded: mock.fn(),
  reviewGuarded: mock.fn(),
};

const fakeTx = { __tx: true };
const mockTransaction = {
  runInTransaction: mock.fn(async (fn) => fn(fakeTx)),
};

const mockNotifications = {
  notify: mock.fn(async () => ({ notification_id: 'noti-1' })),
  notifyMany: mock.fn(async () => []),
};

const mockStorage = {
  saveFile: mock.fn(),
  deleteFile: mock.fn(async () => {}),
  deleteFiles: mock.fn(async () => []),
  publicUrl: mock.fn(),
  signedReadUrl: mock.fn(),
};

let paymentService;

before(async () => {
  mock.module('../../src/repositories/payments.js', { exports: mockPaymentRepo });
  mock.module('../../src/repositories/transaction.js', { exports: mockTransaction });
  mock.module('../../src/services/notifications.js', { exports: mockNotifications });
  mock.module('../../src/utils/storage.js', { exports: mockStorage });

  paymentService = await import('../../src/services/payments.js');
});

const client = { u_id: 'client-1', role: ROLES.CLIENT };
const otherClient = { u_id: 'client-2', role: ROLES.CLIENT };
const provider = { u_id: 'prov-1', role: ROLES.PROVIDER };
const admin = { u_id: 'admin-1', role: ROLES.ADMIN };

const makePayment = (overrides = {}) => ({
  p_id: 'pay-1',
  milestone_id: 'ms-1',
  fee_percent: new Prisma.Decimal('10.00'),
  verification_img: null,
  approved_by_admin_id: null,
  status: PaymentStatus.UNPAID,
  created_at: new Date('2026-12-15T10:00:00Z'),
  milestone: {
    m_id: 'ms-1',
    title: 'Rough-in plumbing',
    amount: new Prisma.Decimal('4000.00'),
    status: 'COMPLETED',
    application: {
      provider_id: provider.u_id,
      contract: { c_id: 'contract-1', status: 'ACTIVE' },
      jobPost: {
        post_id: 'post-1',
        title: 'Kitchen renovation',
        posted_by: client.u_id,
      },
    },
  },
  ...overrides,
});

const fakeFile = {
  buffer: Buffer.from('fake-png-bytes'),
  originalname: 'receipt.png',
  mimetype: 'image/png',
};

describe('paymentsService', () => {
  beforeEach(() => {
    Object.values(mockPaymentRepo).forEach((fn) => fn.mock.resetCalls());
    mockTransaction.runInTransaction.mock.resetCalls();
    mockNotifications.notify.mock.resetCalls();
    mockNotifications.notifyMany.mock.resetCalls();
    Object.values(mockStorage).forEach((fn) => fn.mock.resetCalls());
  });

  describe('listPayments', () => {
    it('enforces viewer scope, computes Decimal money strings, and never leaks verification_img', async () => {
      const row = makePayment({
        status: PaymentStatus.PENDING_VERIFICATION,
        verification_img: 'payment-proofs/secret-key.png',
      });
      mockPaymentRepo.list.mock.mockImplementationOnce(async () => ({ items: [row], total: 1 }));

      const res = await paymentService.listPayments(provider, {
        page: 1,
        limit: 20,
        status: PaymentStatus.PENDING_VERIFICATION,
        providerId: 'spoofed-provider',
      });

      const listArgs = mockPaymentRepo.list.mock.calls[0].arguments[0];
      assert.equal(listArgs.providerId, provider.u_id);
      assert.equal(res.meta.total, 1);
      assert.equal(res.items.length, 1);

      const item = res.items[0];
      assert.equal('verification_img' in item, false);
      assert.equal(item.hasProof, true);
      assert.equal(item.fee_percent, '10.00');
      assert.equal(item.fee_amount, '400.00');
      assert.equal(item.total_amount, '4400.00');
      assert.equal(item.milestone.amount, '4000.00');
      assert.equal(item.contract_id, 'contract-1');
      assert.deepEqual(item.permissions, {
        canUploadProof: false,
        canViewProof: false,
        allowedStatuses: [],
      });
    });

    it('fails closed with an empty list for an unknown role', async () => {
      const res = await paymentService.listPayments({ u_id: 'x', role: 'unknown' }, { page: 1, limit: 20 });
      assert.deepEqual(res, { items: [], meta: { page: 1, limit: 20, total: 0, pages: 0 } });
      assert.equal(mockPaymentRepo.list.mock.callCount(), 0);
    });
  });

  describe('uploadProof', () => {
    it('rejects missing file with 400 and hidden/missing payment with 404', async () => {
      await assert.rejects(
        () => paymentService.uploadProof(client, 'pay-1', null),
        (err) => err.statusCode === 400
      );

      mockPaymentRepo.findById.mock.mockImplementationOnce(async () => null);
      await assert.rejects(
        () => paymentService.uploadProof(client, 'pay-1', fakeFile),
        (err) => err.statusCode === 404
      );

      mockPaymentRepo.findById.mock.mockImplementationOnce(async () => makePayment());
      await assert.rejects(
        () => paymentService.uploadProof(otherClient, 'pay-1', fakeFile),
        (err) => err.statusCode === 404
      );
    });

    it('blocks provider or admin upload with 403', async () => {
      for (const viewer of [provider, admin]) {
        mockPaymentRepo.findById.mock.mockImplementationOnce(async () => makePayment());
        await assert.rejects(
          () => paymentService.uploadProof(viewer, 'pay-1', fakeFile),
          (err) => err.statusCode === 403 && /Only the client/i.test(err.message)
        );
      }
      assert.equal(mockStorage.saveFile.mock.callCount(), 0);
    });

    it('blocks upload on PENDING_VERIFICATION or COMPLETED with 409', async () => {
      for (const status of [PaymentStatus.PENDING_VERIFICATION, PaymentStatus.COMPLETED]) {
        mockPaymentRepo.findById.mock.mockImplementationOnce(async () => makePayment({ status }));
        await assert.rejects(
          () => paymentService.uploadProof(client, 'pay-1', fakeFile),
          (err) => err.statusCode === 409
        );
      }
      assert.equal(mockStorage.saveFile.mock.callCount(), 0);
    });

    it('saves proof to private bucket, updates guarded row, and deletes old proof on re-upload', async () => {
      mockPaymentRepo.findById.mock.mockImplementationOnce(async () =>
        makePayment({
          status: PaymentStatus.REJECTED,
          verification_img: 'payment-proofs/old-proof.png',
        })
      );
      mockStorage.saveFile.mock.mockImplementationOnce(async () => ({
        key: 'payment-proofs/new-proof.png',
      }));
      mockPaymentRepo.setProofGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));

      const res = await paymentService.uploadProof(client, 'pay-1', fakeFile);

      assert.equal(mockStorage.saveFile.mock.callCount(), 1);
      const saveOpts = mockStorage.saveFile.mock.calls[0].arguments[1];
      assert.equal(saveOpts.folder, STORAGE.FOLDERS.PAYMENT_PROOFS);
      assert.equal(saveOpts.visibility, STORAGE.VISIBILITY.PRIVATE);

      assert.equal(mockStorage.deleteFile.mock.callCount(), 1);
      assert.deepEqual(mockStorage.deleteFile.mock.calls[0].arguments, [
        'payment-proofs/old-proof.png',
        STORAGE.VISIBILITY.PRIVATE,
      ]);
      assert.equal(mockNotifications.notify.mock.callCount(), 0);

      assert.equal(res.payment.status, PaymentStatus.PENDING_VERIFICATION);
      assert.equal(res.payment.hasProof, true);
      assert.equal('verification_img' in res.payment, false);
    });

    it('deletes the newly uploaded file and throws 409 when guarded update matches 0 rows', async () => {
      mockPaymentRepo.findById.mock.mockImplementationOnce(async () =>
        makePayment({ status: PaymentStatus.UNPAID })
      );
      mockStorage.saveFile.mock.mockImplementationOnce(async () => ({
        key: 'payment-proofs/orphan.png',
      }));
      mockPaymentRepo.setProofGuarded.mock.mockImplementationOnce(async () => ({ count: 0 }));

      await assert.rejects(
        () => paymentService.uploadProof(client, 'pay-1', fakeFile),
        (err) => err.statusCode === 409
      );

      assert.equal(mockStorage.deleteFile.mock.callCount(), 1);
      assert.deepEqual(mockStorage.deleteFile.mock.calls[0].arguments, [
        'payment-proofs/orphan.png',
        STORAGE.VISIBILITY.PRIVATE,
      ]);
    });
  });

  describe('getProofFile', () => {
    it('returns 404 for provider, unrelated client, missing payment, or missing proof image', async () => {
      const paymentWithProof = makePayment({
        status: PaymentStatus.PENDING_VERIFICATION,
        verification_img: 'payment-proofs/p1.png',
      });

      mockPaymentRepo.findById.mock.mockImplementationOnce(async () => paymentWithProof);
      await assert.rejects(
        () => paymentService.getProofFile(provider, 'pay-1'),
        (err) => err.statusCode === 404
      );

      mockPaymentRepo.findById.mock.mockImplementationOnce(async () => paymentWithProof);
      await assert.rejects(
        () => paymentService.getProofFile(otherClient, 'pay-1'),
        (err) => err.statusCode === 404
      );

      mockPaymentRepo.findById.mock.mockImplementationOnce(async () =>
        makePayment({ status: PaymentStatus.UNPAID, verification_img: null })
      );
      await assert.rejects(
        () => paymentService.getProofFile(client, 'pay-1'),
        (err) => err.statusCode === 404 && /Payment proof/i.test(err.message)
      );
    });

    it('returns a presigned read URL for the owning client and for an admin', async () => {
      const paymentWithProof = makePayment({
        status: PaymentStatus.PENDING_VERIFICATION,
        verification_img: 'payment-proofs/p1.png',
      });
      mockStorage.signedReadUrl.mock.mockImplementation(
        async (key) => `https://storage.test.local/shatably-private/${key}?sig=1`
      );

      for (const viewer of [client, admin]) {
        mockPaymentRepo.findById.mock.mockImplementationOnce(async () => paymentWithProof);
        const url = await paymentService.getProofFile(viewer, 'pay-1');
        assert.match(url, /shatably-private\/payment-proofs\/p1\.png/);
      }
    });
  });

  describe('reviewPayment', () => {
    it('approves PENDING_VERIFICATION, sets approved_by_admin_id and paid_at, and notifies both client and provider in tx', async () => {
      mockPaymentRepo.findById.mock.mockImplementationOnce(async () =>
        makePayment({
          status: PaymentStatus.PENDING_VERIFICATION,
          verification_img: 'payment-proofs/p1.png',
        })
      );
      mockPaymentRepo.reviewGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));

      const res = await paymentService.reviewPayment(admin, 'pay-1', {
        status: PaymentStatus.COMPLETED,
      });

      assert.equal(res.payment.status, PaymentStatus.COMPLETED);
      const { paid_at } = mockPaymentRepo.reviewGuarded.mock.calls[0].arguments[2];
      assert.ok(paid_at instanceof Date);
      assert.ok(Math.abs(Date.now() - paid_at) < 5000);
      assert.deepEqual(mockPaymentRepo.reviewGuarded.mock.calls[0].arguments, [
        'pay-1',
        PaymentStatus.PENDING_VERIFICATION,
        { status: PaymentStatus.COMPLETED, approved_by_admin_id: admin.u_id, paid_at },
        fakeTx,
      ]);

      assert.equal(mockNotifications.notify.mock.callCount(), 2);
      const [clientNoti, clientTx] = mockNotifications.notify.mock.calls[0].arguments;
      const [providerNoti, providerTx] = mockNotifications.notify.mock.calls[1].arguments;
      assert.equal(clientTx, fakeTx);
      assert.equal(providerTx, fakeTx);
      assert.equal(clientNoti.recipientId, client.u_id);
      assert.equal(clientNoti.type, NotificationType.PAYMENT_STATUS);
      assert.match(clientNoti.message, /4400\.00/);
      assert.deepEqual(clientNoti.attachTo, { model: 'payment', id: 'pay-1' });

      assert.equal(providerNoti.recipientId, provider.u_id);
      assert.equal(providerNoti.type, NotificationType.PAYMENT_STATUS);
      assert.match(providerNoti.message, /4000\.00/);
      assert.equal(providerNoti.attachTo, undefined);
    });

    it('rejects PENDING_VERIFICATION with reason and notifies only the client', async () => {
      mockPaymentRepo.findById.mock.mockImplementationOnce(async () =>
        makePayment({
          status: PaymentStatus.PENDING_VERIFICATION,
          verification_img: 'payment-proofs/p1.png',
        })
      );
      mockPaymentRepo.reviewGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));

      const res = await paymentService.reviewPayment(admin, 'pay-1', {
        status: PaymentStatus.REJECTED,
        reason: 'Wrong transfer amount',
      });

      assert.equal(res.payment.status, PaymentStatus.REJECTED);
      assert.equal(mockPaymentRepo.reviewGuarded.mock.calls[0].arguments[2].approved_by_admin_id, null);
      assert.equal(mockPaymentRepo.reviewGuarded.mock.calls[0].arguments[2].paid_at, null);
      assert.equal(mockNotifications.notify.mock.callCount(), 1);
      const [clientNoti] = mockNotifications.notify.mock.calls[0].arguments;
      assert.equal(clientNoti.recipientId, client.u_id);
      assert.match(clientNoti.message, /Wrong transfer amount/);
    });

    it('rejects PENDING_VERIFICATION without a reason cleanly and blocks rejecting a COMPLETED payment (409)', async () => {
      mockPaymentRepo.findById.mock.mockImplementationOnce(async () =>
        makePayment({
          status: PaymentStatus.PENDING_VERIFICATION,
          verification_img: 'payment-proofs/p1.png',
        })
      );
      mockPaymentRepo.reviewGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));

      const res = await paymentService.reviewPayment(admin, 'pay-1', {
        status: PaymentStatus.REJECTED,
      });

      assert.equal(res.payment.status, PaymentStatus.REJECTED);
      assert.equal(mockNotifications.notify.mock.callCount(), 1);
      const [clientNoti] = mockNotifications.notify.mock.calls[0].arguments;
      assert.equal(clientNoti.message.includes('undefined'), false);

      mockPaymentRepo.findById.mock.mockImplementationOnce(async () =>
        makePayment({
          status: PaymentStatus.COMPLETED,
          approved_by_admin_id: admin.u_id,
          verification_img: 'payment-proofs/p1.png',
        })
      );
      await assert.rejects(
        () => paymentService.reviewPayment(admin, 'pay-1', { status: PaymentStatus.REJECTED }),
        (err) => err.statusCode === 409
      );
    });

    it('throws 409 on invalid transition or concurrent status change without notifying', async () => {
      mockPaymentRepo.findById.mock.mockImplementationOnce(async () =>
        makePayment({ status: PaymentStatus.UNPAID })
      );
      await assert.rejects(
        () => paymentService.reviewPayment(admin, 'pay-1', { status: PaymentStatus.COMPLETED }),
        (err) => err.statusCode === 409
      );

      mockPaymentRepo.findById.mock.mockImplementationOnce(async () =>
        makePayment({ status: PaymentStatus.PENDING_VERIFICATION })
      );
      mockPaymentRepo.reviewGuarded.mock.mockImplementationOnce(async () => ({ count: 0 }));
      await assert.rejects(
        () => paymentService.reviewPayment(admin, 'pay-1', { status: PaymentStatus.COMPLETED }),
        (err) => err.statusCode === 409
      );
      assert.equal(mockNotifications.notify.mock.callCount(), 0);
    });
  });
});
