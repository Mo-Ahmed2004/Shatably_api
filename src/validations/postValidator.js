import { z } from 'zod';
import { JobPostStatus, trade_types } from '@prisma/client';
import { PRICE_LIMITS } from '../utils/constants.js';
import {
  uuidParams,
  paginationQuery,
  statusBody,
  positiveMoney,
  sortField,
  requiredText,
  optionalText,
  enumField,
  parseNumberInput,
} from './common.js';

// Shared local fields
const tradeTypeField = enumField(Object.values(trade_types), 'Trade type');

const tradeNeed = z.object({
  type: tradeTypeField,
  count: z.preprocess(
    parseNumberInput(false),
    z
      .number({
        error: (issue) =>
          issue.input === undefined ? 'Trade count is required' : 'Trade count must be a number',
      })
      .int('Trade count must be a whole number')
      .min(1, 'Trade count must be at least 1')
      .max(50, 'Trade count must be at most 50')
  ),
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

const BUDGET_MAX_LABEL = `${PRICE_LIMITS.BUDGET_MAX.toLocaleString('en-US')} EGP`;

export const listPostsQuery = paginationQuery
  .extend({
    q: optionalText('Search text', 100),
    trade: tradeTypeField.optional(),
    city: optionalText('City'),
    property_type: optionalText('Property type', 50),
    minBudget: z.preprocess(
      parseNumberInput(true),
      z
        .number({ error: 'minBudget must be a number' })
        .nonnegative('minBudget cannot be negative')
        .max(PRICE_LIMITS.BUDGET_MAX, `minBudget must be at most ${BUDGET_MAX_LABEL}`)
        .optional()
    ),
    maxBudget: z.preprocess(
      parseNumberInput(true),
      z
        .number({ error: 'maxBudget must be a number' })
        .positive('maxBudget must be greater than 0')
        .max(PRICE_LIMITS.BUDGET_MAX, `maxBudget must be at most ${BUDGET_MAX_LABEL}`)
        .optional()
    ),
    status: enumField(Object.values(JobPostStatus), 'status').optional(), // honoured for admins only
    sort: sortField(['newest', 'budget_high', 'budget_low']),
  })
  .refine(
    (q) => q.minBudget === undefined || q.maxBudget === undefined || q.minBudget <= q.maxBudget,
    {
      path: ['maxBudget'],
      message: 'maxBudget must be greater than or equal to minBudget',
    }
  );

// Create & update
export const createPostSchema = z.object({
  title: requiredText('Title', 150),
  description: optionalText('Description', 5000),
  property_type: requiredText('Property type', 50),
  property_space: optionalText('Property space', 50),
  location: requiredText('Location', 200),
  budget: positiveMoney('Budget', {
    min: PRICE_LIMITS.BUDGET_MIN,
    max: PRICE_LIMITS.BUDGET_MAX,
    optional: true,
  }),
  trades: tradesNeedField,
});

export const updatePostSchema = createPostSchema
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');

// Status
export const postStatusSchema = statusBody(JobPostStatus);
