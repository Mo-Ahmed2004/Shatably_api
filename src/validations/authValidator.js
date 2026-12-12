import { z } from 'zod';
import { trade_types } from '@prisma/client';

// Shared field rules
const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .email('Please provide a valid email address');

const passwordField = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters');

const requiredText = (label, max = 100) =>
  z
    .string()
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} must be at most ${max} characters`);

const optionalText = (label, max = 100) =>
  z.string().trim().max(max, `${label} must be at most ${max} characters`).optional();


// Login & password reset
export const loginSchema = z.object({
  email: emailField,
  password: z.string().min(1, 'Password is required'),
});

export const requestPasswordResetSchema = z.object({
  email: emailField,
});

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(1, 'Reset token is required'),
  password: passwordField,
});

export const changePasswordSchema = z
  .object({
    oldPassword: z.string().min(1, 'Current password is required'),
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

const userFields = {
  fname: requiredText('First name', 50),
  lname: requiredText('Last name', 50),
  email: emailField,
  phone_num: z
    .string()
    .trim()
    .regex(/^\+?[0-9]{8,15}$/, 'Please provide a valid phone number'),
  password: passwordField,
  city: requiredText('City'),
  area: optionalText('Area'),
  street: optionalText('Street', 200),
  preferred_lang: optionalText('Preferred language', 10),
};

export const clientSignupSchema = z.object(userFields);

const providerFields = {
  ...userFields,
  description: requiredText('Description', 2000),
  trades: z
    .array(z.enum(Object.values(trade_types)), {
      error: 'Trades must be a list of valid trade types',
    })
    .min(1, 'Select at least one trade')
    .refine((list) => new Set(list).size === list.length, 'Trades must not contain duplicates'),
};

const workerProviderSchema = z.object({
  ...providerFields,
  provider_type: z.literal('worker'),
  hourly_rate: z.preprocess(
    (val) => {
      if (typeof val === 'number') return val;
      if (typeof val === 'string' && val.trim() !== '') return Number(val);
      return val;
    },
    z
      .number({ error: 'Hourly rate must be a number' })
      .positive('Hourly rate must be greater than 0')
      .max(99999999.99, 'Hourly rate is too large')
  ),
  availability: optionalText('Availability', 200),
  experience: optionalText('Experience', 2000),
});

const contractingCompanyProviderSchema = z.object({
  ...providerFields,
  provider_type: z.literal('contracting_company'),
  name: requiredText('Company name', 150),
  rep_title: optionalText('Representative title'),
  found_at: z.preprocess(
    (val) => {
      if (val === undefined) return undefined;
      if (val instanceof Date) return val;
      if (typeof val === 'string' && val.trim() !== '') return new Date(val);
      return Number.NaN;
    },
    z
      .date({ error: 'Foundation date must be a valid date' })
      .refine((date) => date <= new Date(), 'Foundation date cannot be in the future')
      .optional()
  ),
});

export const providerSignupSchema = z.discriminatedUnion(
  'provider_type',
  [workerProviderSchema, contractingCompanyProviderSchema],
  { error: "provider_type must be either 'worker' or 'contracting_company'" }
);
