import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { UserStatus } from '@prisma/client';
import {
  userIdParams,
  listUsersQuery,
  updateMeSchema,
  deleteMeSchema,
  userStatusSchema,
} from '../../src/validations/userValidator.js';

describe('userValidator', () => {
  describe('updateMeSchema', () => {
    it('rejects empty body with descriptive message', () => {
      const res = updateMeSchema.safeParse({});
      assert.equal(res.success, false);
      assert.ok(res.error.issues.some((i) => /at least one field/i.test(i.message)));
    });

    it('rejects protected/unknown fields (password, status, role) via strict mode', () => {
      for (const field of ['password', 'status', 'role']) {
        const res = updateMeSchema.safeParse({ fname: 'Ahmed', [field]: 'hacked' });
        assert.equal(res.success, false, `Expected ${field} to be rejected`);
      }
    });

    it('lowercases email and trims strings', () => {
      const res = updateMeSchema.safeParse({
        fname: '  Ahmed  ',
        email: '  AHMED@Example.COM ',
        city: ' Cairo ',
      });
      assert.equal(res.success, true);
      assert.equal(res.data.fname, 'Ahmed');
      assert.equal(res.data.email, 'ahmed@example.com');
      assert.equal(res.data.city, 'Cairo');
    });

    it('validates strict Egyptian +20 phone_num regex', () => {
      assert.equal(updateMeSchema.safeParse({ phone_num: '+201012345678' }).success, true);
      assert.equal(updateMeSchema.safeParse({ phone_num: '+201512345678' }).success, true);
      assert.equal(updateMeSchema.safeParse({ phone_num: '01012345678' }).success, false);
      assert.equal(updateMeSchema.safeParse({ phone_num: '+2001012345678' }).success, false);
      assert.equal(updateMeSchema.safeParse({ phone_num: 'abc' }).success, false);
      assert.equal(updateMeSchema.safeParse({ phone_num: '12345' }).success, false);
    });
  });

  describe('deleteMeSchema', () => {
    it('accepts a non-empty password without length rules', () => {
      assert.deepEqual(deleteMeSchema.parse({ password: 'x' }), { password: 'x' });
    });

    it('rejects a missing, empty, or non-string password with descriptive messages', () => {
      const missing = deleteMeSchema.safeParse({});
      assert.equal(missing.success, false);
      assert.equal(missing.error.issues[0].message, 'Password is required');

      const empty = deleteMeSchema.safeParse({ password: '' });
      assert.equal(empty.error.issues[0].message, 'Password is required');

      const notString = deleteMeSchema.safeParse({ password: 12345678 });
      assert.equal(notString.error.issues[0].message, 'Password must be a string');
    });

    it('rejects a missing body and unknown fields', () => {
      const noBody = deleteMeSchema.safeParse(undefined);
      assert.equal(noBody.success, false);
      assert.match(noBody.error.issues[0].message, /password to confirm account deletion/i);

      assert.equal(deleteMeSchema.safeParse({ password: 'x', userId: 'other' }).success, false);
    });
  });

  describe('listUsersQuery', () => {
    it('applies pagination defaults and coerces numeric strings', () => {
      const defaults = listUsersQuery.parse({});
      assert.deepEqual(defaults, { page: 1, limit: 20 });

      const parsed = listUsersQuery.parse({
        page: '2',
        limit: '10',
        role: 'provider',
        status: UserStatus.ACTIVE,
        q: '  mona ',
      });
      assert.deepEqual(parsed, {
        page: 2,
        limit: 10,
        role: 'provider',
        status: UserStatus.ACTIVE,
        q: 'mona',
      });
    });

    it('rejects invalid role and status enums', () => {
      assert.equal(listUsersQuery.safeParse({ role: 'superhero' }).success, false);
      assert.equal(listUsersQuery.safeParse({ status: 'DELETED' }).success, false);
    });
  });

  describe('userIdParams & userStatusSchema', () => {
    it('validates UUID userId param', () => {
      assert.equal(
        userIdParams.safeParse({ userId: '11111111-1111-4111-8111-111111111111' }).success,
        true
      );
      assert.equal(userIdParams.safeParse({ userId: 'not-a-uuid' }).success, false);
    });

    it('validates status enum', () => {
      assert.equal(userStatusSchema.safeParse({ status: UserStatus.SUSPENDED }).success, true);
      assert.equal(userStatusSchema.safeParse({ status: 'UNKNOWN' }).success, false);
    });
  });
});
