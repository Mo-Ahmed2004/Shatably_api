import { z } from 'zod';
import {
  emailField,
  passwordField,
  userProfileFields,
  providerProfileFields,
  workerFields,
  companyFields,
} from './common.js';

// Login & password reset
export const loginSchema = z.object({
  email: emailField,
  password: z
    .string({
      error: (issue) =>
        issue.input === undefined ? 'Password is required' : 'Password must be a string',
    })
    .min(1, 'Password is required'),
});

export const requestPasswordResetSchema = z.object({
  email: emailField,
});

export const resetPasswordSchema = z.object({
  token: z
    .string({
      error: (issue) =>
        issue.input === undefined ? 'Reset token is required' : 'Reset token must be a string',
    })
    .trim()
    .min(1, 'Reset token is required'),
  password: passwordField,
});

export const changePasswordSchema = z
  .object({
    oldPassword: z
      .string({
        error: (issue) =>
          issue.input === undefined
            ? 'Current password is required'
            : 'Current password must be a string',
      })
      .min(1, 'Current password is required'),
    newPassword: passwordField,
    confirmPassword: passwordField,
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Confirmation password must match the new password',
  })
  .refine((data) => data.newPassword !== data.oldPassword, {
    path: ['newPassword'],
    message: 'New password must be different from the current password',
  });

// Sign up
export const clientSignupSchema = z.object({ ...userProfileFields, password: passwordField });

const providerSignupFields = {
  ...userProfileFields,
  password: passwordField,
  ...providerProfileFields,
};

const workerProviderSchema = z.object({
  ...providerSignupFields,
  provider_type: z.literal('worker'),
  ...workerFields,
});

const contractingCompanyProviderSchema = z.object({
  ...providerSignupFields,
  provider_type: z.literal('contracting_company'),
  ...companyFields,
});

export const providerSignupSchema = z.discriminatedUnion(
  'provider_type',
  [workerProviderSchema, contractingCompanyProviderSchema],
  { error: "provider_type must be either 'worker' or 'contracting_company'" }
);
