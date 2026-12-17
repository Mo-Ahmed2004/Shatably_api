import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AdminRole } from '@prisma/client';
import {
  adminIdParams,
  statsQuery,
  reportParams,
  reportQuery,
  createAdminSchema,
  changeAdminRoleSchema,
} from '../../src/validations/adminValidator.js';

const messages = (result) => result.error.issues.map((issue) => issue.message);

const validAdmin = {
  fname: ' Mona ',
  lname: 'Adel',
  email: 'Mona@Example.com',
  phone_num: '+201012345678',
  city: 'Cairo',
  password: 'Password123!',
  role: AdminRole.MODERATOR,
};

describe('adminValidator', () => {
  it('adminIdParams requires a UUID', () => {
    assert.equal(adminIdParams.safeParse({ adminId: 'x' }).success, false);
    const adminId = '11111111-1111-4111-8111-111111111111';
    assert.deepEqual(adminIdParams.parse({ adminId }), { adminId });
  });

  describe('statsQuery', () => {
    it('accepts no dates or only one of them', () => {
      assert.deepEqual(statsQuery.parse({}), {});
      assert.deepEqual(statsQuery.parse({ from: '2026-11-01' }), { from: new Date('2026-11-01') });
    });

    it('makes `to` cover its whole day, so one day is a valid period', () => {
      assert.deepEqual(statsQuery.parse({ from: '2026-12-31', to: '2026-12-31' }), {
        from: new Date('2026-12-31T00:00:00.000Z'),
        to: new Date('2026-12-31T23:59:59.999Z'),
      });
    });

    it('rejects an invalid date and `to` before `from`', () => {
      assert.deepEqual(messages(statsQuery.safeParse({ from: 'soon' })), [
        'from must be a valid date',
      ]);
      const reversed = statsQuery.safeParse({ from: '2026-12-31', to: '2026-12-30' });
      assert.deepEqual(messages(reversed), ['to must be on or after from']);
      assert.deepEqual(reversed.error.issues[0].path, ['to']);
    });
  });

  describe('reports', () => {
    it('reportParams lists the allowed types in its message', () => {
      assert.deepEqual(reportParams.parse({ type: 'payments' }), { type: 'payments' });
      assert.deepEqual(reportParams.parse({ type: 'trades' }), { type: 'trades' });
      assert.deepEqual(reportParams.parse({ type: 'provider-performance' }), {
        type: 'provider-performance',
      });
      assert.deepEqual(messages(reportParams.safeParse({ type: 'reviews' })), [
        'type must be one of: users, posts, contracts, payments, trades, provider-performance',
      ]);
    });

    it('reportQuery defaults to json, validates sortBy/order, and keeps the date rules', () => {
      assert.deepEqual(reportQuery.parse({}), { format: 'json' });
      assert.equal(reportQuery.parse({ format: 'csv' }).format, 'csv');
      assert.deepEqual(reportQuery.parse({ sortBy: 'avg_bid', order: 'asc' }), {
        format: 'json',
        sortBy: 'avg_bid',
        order: 'asc',
      });
      assert.deepEqual(reportQuery.parse({ sortBy: 'win_rate_pct', order: 'desc' }), {
        format: 'json',
        sortBy: 'win_rate_pct',
        order: 'desc',
      });
      assert.deepEqual(messages(reportQuery.safeParse({ format: 'pdf' })), [
        'format must be one of: json, csv',
      ]);
      assert.equal(reportQuery.safeParse({ sortBy: 'unknown_col' }).success, false);
      assert.deepEqual(messages(reportQuery.safeParse({ order: 'up' })), [
        'order must be one of: asc, desc',
      ]);
      const reversed = reportQuery.safeParse({ from: '2026-12-31', to: '2026-12-30' });
      assert.deepEqual(messages(reversed), ['to must be on or after from']);
    });
  });

  describe('admin accounts', () => {
    it('createAdminSchema normalizes the fields like sign-up and drops unknown ones', () => {
      const parsed = createAdminSchema.parse({ ...validAdmin, status: 'BANNED' });
      assert.equal(parsed.fname, 'Mona');
      assert.equal(parsed.email, 'mona@example.com');
      assert.equal('status' in parsed, false);
    });

    it('createAdminSchema reuses the sign-up messages and requires a known role', () => {
      const errorFor = (field, value) =>
        messages(createAdminSchema.safeParse({ ...validAdmin, [field]: value }));

      assert.deepEqual(errorFor('email', 'nope'), ['Please provide a valid email address']);
      assert.deepEqual(errorFor('phone_num', '01012345678'), [
        'Please provide a valid Egyptian phone number starting with +20 (e.g. +201012345678)',
      ]);
      assert.deepEqual(errorFor('password', 'short'), ['Password must be at least 8 characters']);
      const roleMessage = ['role must be one of: SUPER_ADMIN, MODERATOR'];
      assert.deepEqual(errorFor('role', 'OWNER'), roleMessage);
      assert.deepEqual(errorFor('role', undefined), roleMessage);
    });

    it('changeAdminRoleSchema accepts only the admin roles', () => {
      const role = AdminRole.SUPER_ADMIN;
      assert.deepEqual(changeAdminRoleSchema.parse({ role }), { role });
      assert.equal(changeAdminRoleSchema.safeParse({}).success, false);
      assert.equal(changeAdminRoleSchema.safeParse({ role: 'client' }).success, false);
    });
  });
});
