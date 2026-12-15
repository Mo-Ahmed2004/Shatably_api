import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PaymentStatus } from '@prisma/client';
import { ACTORS, ROLES } from '../../src/utils/constants.js';
import {
  relationToPayment,
  canViewPayment,
  canViewProof,
  paymentPermissions,
  paymentScopeFor,
} from '../../src/policies/payments.js';

const client = { u_id: 'client-1', role: ROLES.CLIENT };
const otherClient = { u_id: 'client-2', role: ROLES.CLIENT };
const provider = { u_id: 'prov-1', role: ROLES.PROVIDER };
const otherProvider = { u_id: 'prov-2', role: ROLES.PROVIDER };
const admin = { u_id: 'admin-1', role: ROLES.ADMIN };

const makePayment = ({ status = PaymentStatus.UNPAID, verification_img = null } = {}) => ({
  p_id: 'pay-1',
  status,
  verification_img,
  milestone: {
    m_id: 'ms-1',
    application: {
      provider_id: provider.u_id,
      contract: { c_id: 'contract-1' },
      jobPost: { post_id: 'post-1', posted_by: client.u_id },
    },
  },
});

describe('paymentsPolicy', () => {
  describe('relationToPayment, canViewPayment & canViewProof', () => {
    const payment = makePayment({
      status: PaymentStatus.PENDING_VERIFICATION,
      verification_img: 'payment-proofs/proof.png',
    });

    it('identifies client, provider, admin, and unrelated viewers', () => {
      assert.equal(relationToPayment(client, payment), ACTORS.CLIENT);
      assert.equal(relationToPayment(provider, payment), ACTORS.PROVIDER);
      assert.equal(relationToPayment(admin, payment), ACTORS.ADMIN);
      assert.equal(relationToPayment(otherClient, payment), ACTORS.NONE);
      assert.equal(relationToPayment(otherProvider, payment), ACTORS.NONE);
      assert.equal(relationToPayment(null, payment), ACTORS.NONE);
      assert.equal(relationToPayment(client, null), ACTORS.NONE);
    });

    it('lets participants and admin view the payment, but hides proof from the provider', () => {
      assert.equal(canViewPayment(client, payment), true);
      assert.equal(canViewPayment(provider, payment), true);
      assert.equal(canViewPayment(admin, payment), true);
      assert.equal(canViewPayment(otherClient, payment), false);
      assert.equal(canViewPayment(otherProvider, payment), false);

      assert.equal(canViewProof(client, payment), true);
      assert.equal(canViewProof(admin, payment), true);
      assert.equal(canViewProof(provider, payment), false);
      assert.equal(canViewProof(otherClient, payment), false);
    });
  });

  describe('paymentPermissions', () => {
    it('enables canUploadProof only for client on UNPAID or REJECTED payments', () => {
      const unpaid = makePayment({ status: PaymentStatus.UNPAID });
      const rejected = makePayment({
        status: PaymentStatus.REJECTED,
        verification_img: 'payment-proofs/old.png',
      });
      const pending = makePayment({
        status: PaymentStatus.PENDING_VERIFICATION,
        verification_img: 'payment-proofs/new.png',
      });
      const completed = makePayment({
        status: PaymentStatus.COMPLETED,
        verification_img: 'payment-proofs/ok.png',
      });

      assert.deepEqual(paymentPermissions(client, unpaid), {
        canUploadProof: true,
        canViewProof: false,
        allowedStatuses: [],
      });
      assert.deepEqual(paymentPermissions(client, rejected), {
        canUploadProof: true,
        canViewProof: true,
        allowedStatuses: [],
      });
      assert.deepEqual(paymentPermissions(client, pending), {
        canUploadProof: false,
        canViewProof: true,
        allowedStatuses: [],
      });
      assert.deepEqual(paymentPermissions(client, completed), {
        canUploadProof: false,
        canViewProof: true,
        allowedStatuses: [],
      });
    });

    it('keeps provider strictly read-only with canViewProof=false even when a proof exists', () => {
      const pending = makePayment({
        status: PaymentStatus.PENDING_VERIFICATION,
        verification_img: 'payment-proofs/proof.png',
      });
      assert.deepEqual(paymentPermissions(provider, pending), {
        canUploadProof: false,
        canViewProof: false,
        allowedStatuses: [],
      });
    });

    it('returns admin allowedStatuses for PENDING_VERIFICATION and COMPLETED correction', () => {
      const unpaid = makePayment({ status: PaymentStatus.UNPAID });
      const pending = makePayment({
        status: PaymentStatus.PENDING_VERIFICATION,
        verification_img: 'payment-proofs/proof.png',
      });
      const completed = makePayment({
        status: PaymentStatus.COMPLETED,
        verification_img: 'payment-proofs/proof.png',
      });
      const rejected = makePayment({
        status: PaymentStatus.REJECTED,
        verification_img: 'payment-proofs/proof.png',
      });

      assert.deepEqual(paymentPermissions(admin, unpaid), {
        canUploadProof: false,
        canViewProof: false,
        allowedStatuses: [],
      });
      assert.deepEqual(paymentPermissions(admin, pending), {
        canUploadProof: false,
        canViewProof: true,
        allowedStatuses: [PaymentStatus.COMPLETED, PaymentStatus.REJECTED],
      });
      assert.deepEqual(paymentPermissions(admin, completed), {
        canUploadProof: false,
        canViewProof: true,
        allowedStatuses: [PaymentStatus.REJECTED],
      });
      assert.deepEqual(paymentPermissions(admin, rejected), {
        canUploadProof: false,
        canViewProof: true,
        allowedStatuses: [],
      });
    });
  });

  describe('paymentScopeFor', () => {
    it('returns the expected scope per role and fails closed for unknown roles', () => {
      assert.deepEqual(paymentScopeFor(client), { clientId: client.u_id });
      assert.deepEqual(paymentScopeFor(provider), { providerId: provider.u_id });
      assert.deepEqual(paymentScopeFor(admin), {});
      assert.deepEqual(paymentScopeFor({ u_id: 'x', role: 'guest' }), { clientId: null });
    });
  });
});
