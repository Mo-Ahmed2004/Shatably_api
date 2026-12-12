import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  clientSignupSchema,
  providerSignupSchema,
  loginSchema,
  requestPasswordResetSchema,
  resetPasswordSchema,
  changePasswordSchema,
} from '../../src/validations/authValidator.js';

const baseUser = {
  fname: 'Ahmed',
  lname: 'Ali',
  email: 'ahmed@example.com',
  phone_num: '01012345678',
  password: 'Password123!',
  city: 'Cairo',
};

describe('authValidator', () => {
  describe('clientSignupSchema', () => {
    it('trims text fields, lowercases email, and strips unknown fields', () => {
      const result = clientSignupSchema.safeParse({
        ...baseUser,
        fname: '  Ahmed  ',
        email: '  AHMED@Example.COM  ',
        area: '  Nasr City  ',
        status: 'BANNED',
        role: 'admin',
      });

      assert.equal(result.success, true);
      assert.equal(result.data.fname, 'Ahmed');
      assert.equal(result.data.email, 'ahmed@example.com');
      assert.equal(result.data.area, 'Nasr City');
      assert.equal('status' in result.data, false);
      assert.equal('role' in result.data, false);
    });

    it('rejects invalid email, short password, and invalid phone number', () => {
      const result = clientSignupSchema.safeParse({
        ...baseUser,
        email: 'not-an-email',
        phone_num: '123',
        password: 'short',
      });

      assert.equal(result.success, false);
      const fields = result.error.issues.map((i) => i.path[0]);
      assert.ok(fields.includes('email'));
      assert.ok(fields.includes('phone_num'));
      assert.ok(fields.includes('password'));
    });

    it('accepts international phone numbers with leading +', () => {
      const result = clientSignupSchema.safeParse({
        ...baseUser,
        phone_num: '+201012345678',
      });

      assert.equal(result.success, true);
      assert.equal(result.data.phone_num, '+201012345678');
    });
  });

  describe('providerSignupSchema', () => {
    it('accepts a valid worker payload and coerces numeric string hourly_rate', () => {
      const result = providerSignupSchema.safeParse({
        ...baseUser,
        provider_type: 'worker',
        description: 'Residential electrician',
        trades: ['ELECTRICAL', 'SMART_HOME'],
        hourly_rate: '150',
        availability: 'Weekdays 9am-5pm',
      });

      assert.equal(result.success, true);
      assert.equal(result.data.provider_type, 'worker');
      assert.equal(result.data.hourly_rate, 150);
    });

    it('accepts a valid contracting_company payload and parses found_at date', () => {
      const result = providerSignupSchema.safeParse({
        ...baseUser,
        provider_type: 'contracting_company',
        description: 'Full renovation firm',
        trades: ['PAINTING', 'TILING'],
        name: 'BuildCo Contracting',
        rep_title: 'Managing Director',
        found_at: '2015-03-01',
      });

      assert.equal(result.success, true);
      assert.equal(result.data.provider_type, 'contracting_company');
      assert.ok(result.data.found_at instanceof Date);
    });

    it('rejects duplicate trades, empty trades, and non-positive hourly_rate', () => {
      const result = providerSignupSchema.safeParse({
        ...baseUser,
        provider_type: 'worker',
        description: 'Electrician',
        trades: ['ELECTRICAL', 'ELECTRICAL'],
        hourly_rate: 0,
      });

      assert.equal(result.success, false);
      const messages = result.error.issues.map((i) => i.message);
      assert.ok(messages.some((m) => /duplicates/i.test(m)));
      assert.ok(messages.some((m) => /greater than 0/i.test(m)));
    });

    it('rejects future found_at dates and unknown provider_type', () => {
      const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      const companyRes = providerSignupSchema.safeParse({
        ...baseUser,
        provider_type: 'contracting_company',
        description: 'Renovation firm',
        trades: ['PAINTING'],
        name: 'FutureCo',
        found_at: future,
      });
      assert.equal(companyRes.success, false);

      const unknownTypeRes = providerSignupSchema.safeParse({
        ...baseUser,
        provider_type: 'agency',
        description: 'Agency',
        trades: ['PAINTING'],
      });
      assert.equal(unknownTypeRes.success, false);
    });
  });

  describe('login & password schemas', () => {
    it('validates loginSchema email normalization and non-empty password', () => {
      const valid = loginSchema.safeParse({ email: ' USER@Example.COM ', password: 'x' });
      assert.equal(valid.success, true);
      assert.equal(valid.data.email, 'user@example.com');

      const invalid = loginSchema.safeParse({ email: 'bad', password: '' });
      assert.equal(invalid.success, false);
    });

    it('validates requestPasswordResetSchema and resetPasswordSchema', () => {
      assert.equal(
        requestPasswordResetSchema.safeParse({ email: 'Ahmed@Example.com' }).success,
        true
      );
      assert.equal(
        resetPasswordSchema.safeParse({ token: '  abc123  ', password: 'newPassword1' }).success,
        true
      );
      assert.equal(
        resetPasswordSchema.safeParse({ token: '', password: 'short' }).success,
        false
      );
    });

    it('validates password change fields, requires matching confirmation, and rejects reusing oldPassword', () => {
      const payload = {
        oldPassword: 'CurrentPassword123!',
        newPassword: 'NewPassword123!',
        confirmPassword: 'NewPassword123!',
      };

      assert.equal(changePasswordSchema.safeParse(payload).success, true);
      assert.equal(
        changePasswordSchema.safeParse({ ...payload, oldPassword: 'short' }).success,
        true
      );
      assert.equal(
        changePasswordSchema.safeParse({ ...payload, oldPassword: '' }).success,
        false
      );
      assert.equal(
        changePasswordSchema.safeParse({
          ...payload,
          confirmPassword: 'DifferentPassword123!',
        }).success,
        false
      );
      assert.equal(
        changePasswordSchema.safeParse({
          oldPassword: 'SamePassword123!',
          newPassword: 'SamePassword123!',
          confirmPassword: 'SamePassword123!',
        }).success,
        false
      );
    });
  });
});
