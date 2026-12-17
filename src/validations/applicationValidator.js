import { z } from 'zod';
import { ApplicationStatus } from '@prisma/client';
import { PRICE_LIMITS } from '../utils/constants.js';
import {
  uuidParams,
  paginationQuery,
  statusBody,
  positiveMoney,
  dateField,
  requiredText,
  optionalText,
} from './common.js';
import { milestonesSumToBid, milestonesDueAfterStart } from '../utils/milestones.js';

// Shared local fields
const MAX_MILESTONES = 20;

const milestoneInput = z.object({
  title: requiredText('Milestone title', 150),
  description: optionalText('Milestone description', 2000),
  amount: positiveMoney('Milestone amount', { max: PRICE_LIMITS.MILESTONE_MAX }),
  due_date: dateField('Due date'),
});

const applicationBody = z.object({
  bid: positiveMoney('Bid', { min: PRICE_LIMITS.BID_MIN, max: PRICE_LIMITS.BID_MAX }),
  message: optionalText('Message', 2000),
  start_date: dateField('Start date'),
  duration: requiredText('Duration', 50),
  milestones: z
    .array(milestoneInput, {
      error: (issue) =>
        issue.input === undefined ? 'Add at least one milestone' : 'Milestones must be a list',
    })
    .min(1, 'Add at least one milestone')
    .max(MAX_MILESTONES, `At most ${MAX_MILESTONES} milestones`),
});

// UTC midnight: `YYYY-MM-DD` strings parse as UTC midnight, so comparing in UTC avoids
// timezone drift rejecting "today" when local date != UTC date.
const startOfToday = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
};

// Cross-field rules (skipped when the fields involved are absent, so partial edits reuse them;
// the service re-checks a partial edit against the stored values)
const sumsToBid = (b) => !b.milestones || b.bid === undefined || milestonesSumToBid(b.milestones, b.bid);
const datesAfterStart = (b) =>
  !b.milestones || !b.start_date || milestonesDueAfterStart(b.milestones, b.start_date);
const startNotPast = (b) => !b.start_date || b.start_date >= startOfToday();

const SUM_RULE = { path: ['milestones'], message: 'Milestone amounts must add up to the bid' };
const DATE_RULE = {
  path: ['milestones'],
  message: 'Milestone due dates must be on or after the start date',
};
const START_RULE = { path: ['start_date'], message: 'Start date cannot be in the past' };

// Params & queries
export const applicationIdParams = uuidParams('appId');

export const listApplicationsQuery = paginationQuery.extend({
  status: z
    .enum(Object.values(ApplicationStatus), {
      error: `status must be one of: ${Object.values(ApplicationStatus).join(', ')}`,
    })
    .optional(),
  postId: z.uuid('postId must be a valid id').optional(),
});

// Create & update
export const createApplicationSchema = applicationBody
  .refine(sumsToBid, SUM_RULE)
  .refine(datesAfterStart, DATE_RULE)
  .refine(startNotPast, START_RULE);

export const updateApplicationSchema = applicationBody
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update')
  .refine(sumsToBid, SUM_RULE)
  .refine(datesAfterStart, DATE_RULE)
  .refine(startNotPast, START_RULE);

// Status
export const applicationStatusSchema = statusBody(ApplicationStatus);
