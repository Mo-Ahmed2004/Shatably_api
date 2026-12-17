import { z } from 'zod';
import { AdminRole } from '@prisma/client';
import {
  REPORT_FORMATS,
  REPORT_SORT_FIELDS,
  REPORT_SORT_ORDERS,
  REPORT_TYPES,
} from '../utils/constants.js';
import { uuidParams, dateField, passwordField, userProfileFields } from './common.js';

// Fields
const adminRoleField = z.enum(Object.values(AdminRole), {
  error: `role must be one of: ${Object.values(AdminRole).join(', ')}`,
});

// `to` covers its whole day (UTC): `to=2026-12-31` includes everything that happened on the 31st
const endOfDay = (date) => new Date(new Date(date).setUTCHours(23, 59, 59, 999));

const dateRange = z
  .object({
    from: dateField('from').optional(),
    to: dateField('to').transform(endOfDay).optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to, {
    path: ['to'],
    message: 'to must be on or after from',
  });

// Params & queries
export const adminIdParams = uuidParams('adminId');

export const statsQuery = dateRange;

export const reportParams = z.object({
  type: z.enum(REPORT_TYPES, { error: `type must be one of: ${REPORT_TYPES.join(', ')}` }),
});

const ALL_REPORT_SORT_FIELDS = [...new Set(Object.values(REPORT_SORT_FIELDS).flat())];

// safeExtend, because plain extend throws on a schema that has a refine
export const reportQuery = dateRange.safeExtend({
  format: z
    .enum(Object.values(REPORT_FORMATS), {
      error: `format must be one of: ${Object.values(REPORT_FORMATS).join(', ')}`,
    })
    .default(REPORT_FORMATS.JSON),
  sortBy: z
    .enum(ALL_REPORT_SORT_FIELDS, {
      error: `sortBy must be one of: ${ALL_REPORT_SORT_FIELDS.join(', ')}`,
    })
    .optional(),
  order: z
    .enum(Object.values(REPORT_SORT_ORDERS), {
      error: `order must be one of: ${Object.values(REPORT_SORT_ORDERS).join(', ')}`,
    })
    .optional(),
});

// Create & role
export const createAdminSchema = z.object({
  ...userProfileFields,
  password: passwordField,
  role: adminRoleField,
});

export const changeAdminRoleSchema = z.object({ role: adminRoleField });
