import { z } from 'zod';
import { trade_types } from '@prisma/client';
import { PAGINATION } from '../utils/constants.js';

// ─── Shared field primitives ────────────────────────────────────────────────────
export const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .email('Please provide a valid email address');

export const passwordField = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters');

export const phoneField = z
  .string()
  .trim()
  .regex(
    /^\+201[0125][0-9]{8}$/,
    'Please provide a valid Egyptian phone number starting with +20 (e.g. +201012345678)'
  );

export const requiredText = (label, max = 100) =>
  z
    .string()
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} must be at most ${max} characters`);

export const optionalText = (label, max = 100) =>
  z.string().trim().max(max, `${label} must be at most ${max} characters`).optional();

export const tradesField = z
  .array(z.enum(Object.values(trade_types)), {
    error: 'Trades must be a list of valid trade types',
  })
  .min(1, 'Select at least one trade')
  .refine((list) => new Set(list).size === list.length, 'Trades must not contain duplicates');

// Accepts numbers and numeric strings (multipart bodies arrive as strings)
export const hourlyRateField = z.preprocess(
  (val) => {
    if (typeof val === 'number') return val;
    if (typeof val === 'string' && val.trim() !== '') return Number(val);
    return val;
  },
  z
    .number({ error: 'Hourly rate must be a number' })
    .positive('Hourly rate must be greater than 0')
    .max(99999999.99, 'Hourly rate is too large')
);

export const foundAtField = z.preprocess(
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
);

// ─── Shared field objects (spread into schemas; use z.object(...).partial() for edits) ───
export const userProfileFields = {
  fname: requiredText('First name', 50),
  lname: requiredText('Last name', 50),
  email: emailField,
  phone_num: phoneField,
  city: requiredText('City'),
  area: optionalText('Area'),
  street: optionalText('Street', 200),
  preferred_lang: optionalText('Preferred language', 10),
};

export const providerProfileFields = {
  description: requiredText('Description', 2000),
  trades: tradesField,
};

export const workerFields = {
  hourly_rate: hourlyRateField,
  availability: optionalText('Availability', 200),
  experience: optionalText('Experience', 2000),
};

export const companyFields = {
  name: requiredText('Company name', 150),
  rep_title: optionalText('Representative title'),
  found_at: foundAtField,
};

// ─── Shared params / query shapes ───────────────────────────────────────────────
export const uuidParams = (...names) =>
  z.object(Object.fromEntries(names.map((n) => [n, z.uuid(`${n} must be a valid id`)])));

export const paginationQuery = z.object({
  page: z.coerce.number().int().min(1, 'page must be at least 1').default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'limit must be at least 1')
    .max(PAGINATION.MAX_LIMIT, `limit must be at most ${PAGINATION.MAX_LIMIT}`)
    .default(PAGINATION.DEFAULT_LIMIT),
});

export const sortField = (values) =>
  z.enum(values, { error: `sort must be one of: ${values.join(', ')}` }).optional();

// ─── Shared body shapes ─────────────────────────────────────────────────────────
// Takes a Prisma enum (e.g. `import { UserStatus } from '@prisma/client'`) so validation never drifts from the DB.
export const statusBody = (prismaEnum) =>
  z.object({
    status: z.enum(Object.values(prismaEnum), {
      error: `status must be one of: ${Object.values(prismaEnum).join(', ')}`,
    }),
    reason: optionalText('Reason', 500),
  });

export const positiveMoney = (label) =>
  z.coerce
    .number({ error: `${label} must be a number` })
    .positive(`${label} must be greater than 0`)
    .max(9999999999.99, `${label} is too large`);

export const dateField = (label) => z.coerce.date({ error: `${label} must be a valid date` });
