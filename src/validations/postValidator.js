import { z } from 'zod';
import { JobPostStatus, trade_types } from '@prisma/client';
import {
  uuidParams,
  paginationQuery,
  statusBody,
  positiveMoney,
  sortField,
  requiredText,
  optionalText,
} from './common.js';

// Shared local fields
const tradeTypeField = z.enum(Object.values(trade_types), {
  error: `Trade type must be one of: ${Object.values(trade_types).join(', ')}`,
});

const tradeNeed = z.object({
  type: tradeTypeField,
  count: z.coerce
    .number({ error: 'Trade count must be a number' })
    .int('Trade count must be a whole number')
    .min(1, 'Trade count must be at least 1')
    .max(50, 'Trade count must be at most 50'),
});

// Multipart sends `trades` as JSON text. A malformed string is reported as a 400, never a 500.
const parseJsonText = (value, ctx) => {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    ctx.issues.push({ code: 'custom', message: 'Trades must be valid JSON', input: value });
    return z.NEVER;
  }
};

const tradesNeedField = z.preprocess(
  parseJsonText,
  z
    .array(tradeNeed, {
      error: (issue) =>
        issue.input === undefined
          ? 'Add at least one trade'
          : 'Trades must be a list of { type, count } items',
    })
    .min(1, 'Add at least one trade')
    .refine(
      (list) => new Set(list.map((t) => t.type)).size === list.length,
      'Each trade can appear only once'
    )
);

// Params & queries
export const postIdParams = uuidParams('postId');

export const postPhotoParams = uuidParams('postId', 'photoId');

export const listPostsQuery = paginationQuery
  .extend({
    q: optionalText('Search text', 100),
    trade: tradeTypeField.optional(),
    city: optionalText('City'),
    property_type: optionalText('Property type', 50),
    minBudget: z.coerce.number().nonnegative('minBudget cannot be negative').optional(),
    maxBudget: z.coerce.number().positive('maxBudget must be greater than 0').optional(),
    status: z.enum(Object.values(JobPostStatus)).optional(), // honoured for admins only
    sort: sortField(['newest', 'budget_high', 'budget_low']),
  })
  .refine((q) => !q.minBudget || !q.maxBudget || q.minBudget <= q.maxBudget, {
    path: ['maxBudget'],
    message: 'maxBudget must be greater than minBudget',
  });

// Create & update
export const createPostSchema = z.object({
  title: requiredText('Title', 150),
  description: optionalText('Description', 5000),
  property_type: requiredText('Property type', 50),
  property_space: optionalText('Property space', 50),
  location: requiredText('Location', 200),
  budget: positiveMoney('Budget').optional(),
  trades: tradesNeedField,
});

export const updatePostSchema = createPostSchema
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');

// Status
export const postStatusSchema = statusBody(JobPostStatus);
