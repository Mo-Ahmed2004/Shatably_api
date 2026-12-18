import { z } from 'zod';
import { trade_types } from '@prisma/client';
import { PAGINATION, PRICE_LIMITS } from '../utils/constants.js';

const formatEgp = (amount) => `${amount.toLocaleString('en-US')} EGP`;

// Coerces numeric strings (e.g. multipart / query params) without turning "" or booleans into 0/1.
// When `emptyAsUndefined` is true, blank strings are treated as omitted so optional fields don't fail.
export const parseNumberInput =
  (emptyAsUndefined = false) =>
  (val) => {
    if (val === undefined) return undefined;
    if (typeof val === 'number') return val;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed === '') return emptyAsUndefined ? undefined : val;
      return Number(trimmed);
    }
    return val;
  };

export const enumField = (values, label) =>
  z.enum(values, { error: `${label} must be one of: ${values.join(', ')}` });

// ─── Shared field primitives ────────────────────────────────────────────────────
export const emailField = z
  .string({
    error: (issue) =>
      issue.input === undefined ? 'Email is required' : 'Please provide a valid email address',
  })
  .trim()
  .toLowerCase()
  .email('Please provide a valid email address');

export const passwordField = z
  .string({
    error: (issue) =>
      issue.input === undefined ? 'Password is required' : 'Password must be a string',
  })
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters');

// An existing password typed to confirm an action (login, password change, account deletion).
// No length rules: it only has to be present, the service compares it with the stored hash.
export const currentPasswordField = (label = 'Password') =>
  z
    .string({
      error: (issue) =>
        issue.input === undefined ? `${label} is required` : `${label} must be a string`,
    })
    .min(1, `${label} is required`);

export const phoneField = z
  .string({
    error: (issue) =>
      issue.input === undefined
        ? 'Phone number is required'
        : 'Please provide a valid Egyptian phone number starting with +20 (e.g. +201012345678)',
  })
  .trim()
  .regex(
    /^\+201[0125][0-9]{8}$/,
    'Please provide a valid Egyptian phone number starting with +20 (e.g. +201012345678)'
  );

export const requiredText = (label, max = 100) =>
  z
    .string({
      error: (issue) =>
        issue.input === undefined ? `${label} is required` : `${label} must be text`,
    })
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} must be at most ${max} characters`);

export const optionalText = (label, max = 100) =>
  z
    .string({ error: `${label} must be text` })
    .trim()
    .max(max, `${label} must be at most ${max} characters`)
    .optional();

export const tradesField = z
  .array(
    z.enum(Object.values(trade_types), {
      error: `Each trade must be one of: ${Object.values(trade_types).join(', ')}`,
    }),
    {
      error: (issue) =>
        issue.input === undefined
          ? 'Select at least one trade'
          : 'Trades must be a list of valid trade types',
    }
  )
  .min(1, 'Select at least one trade')
  .refine((list) => new Set(list).size === list.length, 'Trades must not contain duplicates');

// Accepts numbers and numeric strings (multipart bodies arrive as strings)
export const hourlyRateField = z.preprocess(
  parseNumberInput(false),
  z
    .number({
      error: (issue) =>
        issue.input === undefined ? 'Hourly rate is required' : 'Hourly rate must be a number',
    })
    .min(
      PRICE_LIMITS.HOURLY_RATE_MIN,
      `Hourly rate must be at least ${formatEgp(PRICE_LIMITS.HOURLY_RATE_MIN)}`
    )
    .max(
      PRICE_LIMITS.HOURLY_RATE_MAX,
      `Hourly rate must be at most ${formatEgp(PRICE_LIMITS.HOURLY_RATE_MAX)}`
    )
);

export const foundAtField = z.preprocess(
  (val) => {
    if (val === undefined || (typeof val === 'string' && val.trim() === '')) return undefined;
    if (val instanceof Date) return val;
    if (typeof val === 'string') return new Date(val);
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
  page: z.preprocess(
    parseNumberInput(true),
    z
      .number({ error: 'page must be a whole number' })
      .int('page must be a whole number')
      .min(1, 'page must be at least 1')
      .max(PAGINATION.MAX_PAGE, `page must be at most ${PAGINATION.MAX_PAGE}`)
      .default(1)
  ),
  limit: z.preprocess(
    parseNumberInput(true),
    z
      .number({ error: 'limit must be a whole number' })
      .int('limit must be a whole number')
      .min(1, 'limit must be at least 1')
      .max(PAGINATION.MAX_LIMIT, `limit must be at most ${PAGINATION.MAX_LIMIT}`)
      .default(PAGINATION.DEFAULT_LIMIT)
  ),
});

export const sortField = (values) => enumField(values, 'sort').optional();

// ─── Shared body shapes ─────────────────────────────────────────────────────────
// Takes a Prisma enum (e.g. `import { UserStatus } from '@prisma/client'`) so validation never drifts from the DB.
export const statusBody = (prismaEnum) =>
  z.object({
    status: enumField(Object.values(prismaEnum), 'status'),
    reason: optionalText('Reason', 500),
  });

export const positiveMoney = (
  label,
  { min, max = PRICE_LIMITS.MILESTONE_MAX, optional = false } = {}
) => {
  let num = z.number({
    error: (issue) =>
      issue.input === undefined ? `${label} is required` : `${label} must be a number`,
  });

  if (min !== undefined) {
    num = num.min(min, `${label} must be at least ${formatEgp(min)}`);
  } else {
    num = num.positive(`${label} must be greater than 0`);
  }

  num = num.max(max, `${label} must be at most ${formatEgp(max)}`);

  return z.preprocess(parseNumberInput(optional), optional ? num.optional() : num);
};

export const dateField = (label) => z.coerce.date({ error: `${label} must be a valid date` });
