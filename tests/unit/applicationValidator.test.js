import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ApplicationStatus } from '@prisma/client';
import {
  applicationIdParams,
  listApplicationsQuery,
  createApplicationSchema,
  updateApplicationSchema,
  applicationStatusSchema,
} from '../../src/validations/applicationValidator.js';

const messagesOf = (result) => result.error.issues.map((i) => i.message);

// YYYY-MM-DD `days` from today (keeps the "not in the past" rule valid whenever the suite runs)
const inDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

const milestone = (amount, dueInDays, title = 'Phase') => ({
  title,
  amount,
  due_date: inDays(dueInDays),
});

const validApplication = () => ({
  bid: '1500',
  message: 'I can start next week',
  start_date: inDays(10),
  duration: '3 weeks',
  milestones: [milestone(1000, 15, 'Pipes'), milestone('500.00', 25, 'Finishing')],
});

describe('applicationValidator', () => {
  describe('createApplicationSchema', () => {
    it('accepts a valid body and coerces money and dates', () => {
      const result = createApplicationSchema.safeParse(validApplication());
      assert.equal(result.success, true);
      assert.equal(result.data.bid, 1500);
      assert.equal(result.data.milestones[1].amount, 500);
      assert.ok(result.data.start_date instanceof Date);
      assert.ok(result.data.milestones[0].due_date instanceof Date);
    });

    it('rejects milestones that do not add up to the bid', () => {
      const result = createApplicationSchema.safeParse({ ...validApplication(), bid: 1600 });
      assert.equal(result.success, false);
      assert.ok(messagesOf(result).includes('Milestone amounts must add up to the bid'));
      assert.deepEqual(result.error.issues[0].path, ['milestones']);
    });

    it('tolerates cent rounding in the sum', () => {
      const result = createApplicationSchema.safeParse({
        ...validApplication(),
        bid: 500.3,
        milestones: [milestone(500.1, 15), milestone(0.2, 20)],
      });
      assert.equal(result.success, true);
    });

    it('rejects a milestone due before the start date', () => {
      const result = createApplicationSchema.safeParse({
        ...validApplication(),
        milestones: [milestone(1000, 5), milestone(500, 25)],
      });
      assert.ok(messagesOf(result).includes('Milestone due dates must be on or after the start date'));
    });

    it('rejects a start date in the past but accepts today', () => {
      const past = createApplicationSchema.safeParse({
        ...validApplication(),
        start_date: inDays(-2),
        milestones: [milestone(1500, 5)],
      });
      assert.ok(messagesOf(past).includes('Start date cannot be in the past'));

      const today = createApplicationSchema.safeParse({
        ...validApplication(),
        start_date: inDays(0),
        milestones: [milestone(1500, 5)],
      });
      assert.equal(today.success, true);
    });

    it('requires between 1 and 20 milestones', () => {
      const none = createApplicationSchema.safeParse({ ...validApplication(), milestones: [] });
      assert.ok(messagesOf(none).includes('Add at least one milestone'));

      const many = Array.from({ length: 21 }, () => milestone(50, 15));
      const tooMany = createApplicationSchema.safeParse({ ...validApplication(), bid: 1050, milestones: many });
      assert.ok(messagesOf(tooMany).includes('At most 20 milestones'));

      const twenty = createApplicationSchema.safeParse({
        ...validApplication(),
        bid: 1000,
        milestones: many.slice(0, 20),
      });
      assert.equal(twenty.success, true);
    });

    it('enforces bid bounds between 500 EGP and 500,000 EGP', () => {
      const tooLow = createApplicationSchema.safeParse({
        ...validApplication(),
        bid: 499,
        milestones: [milestone(499, 15)],
      });
      assert.equal(tooLow.success, false);
      assert.ok(messagesOf(tooLow).includes('Bid must be at least 500 EGP'));

      const tooHigh = createApplicationSchema.safeParse({
        ...validApplication(),
        bid: 500001,
        milestones: [milestone(500001, 15)],
      });
      assert.equal(tooHigh.success, false);
      assert.ok(messagesOf(tooHigh).includes('Bid must be at most 500,000 EGP'));
    });

    it('requires bid, duration and milestone fields', () => {
      const result = createApplicationSchema.safeParse({
        start_date: inDays(10),
        duration: '  ',
        milestones: [{ title: '', amount: 0, due_date: 'not-a-date' }],
      });
      assert.equal(result.success, false);
      const messages = messagesOf(result);
      assert.ok(messages.includes('Duration is required'));
      assert.ok(messages.includes('Milestone title is required'));
      assert.ok(messages.includes('Milestone amount must be greater than 0'));
      assert.ok(messages.includes('Due date must be a valid date'));
    });
  });

  describe('updateApplicationSchema', () => {
    it('rejects an empty body', () => {
      assert.ok(messagesOf(updateApplicationSchema.safeParse({})).includes('Provide at least one field to update'));
    });

    it('accepts a single field', () => {
      assert.equal(updateApplicationSchema.safeParse({ message: 'Updated note' }).success, true);
    });

    it('still checks dates when milestones and start_date are both sent', () => {
      const result = updateApplicationSchema.safeParse({
        start_date: inDays(20),
        milestones: [milestone(1500, 10)],
      });
      assert.ok(messagesOf(result).includes('Milestone due dates must be on or after the start date'));
    });

    it('checks the sum when bid and milestones are both sent', () => {
      const result = updateApplicationSchema.safeParse({ bid: 999, milestones: [milestone(1500, 10)] });
      assert.ok(messagesOf(result).includes('Milestone amounts must add up to the bid'));
    });

    it('leaves a milestones-only edit to the service (no bid to compare against)', () => {
      assert.equal(updateApplicationSchema.safeParse({ milestones: [milestone(1, 10)] }).success, true);
    });

    it('rejects a past start date on edit too', () => {
      const result = updateApplicationSchema.safeParse({ start_date: inDays(-1) });
      assert.ok(messagesOf(result).includes('Start date cannot be in the past'));
    });
  });

  describe('queries, params & status', () => {
    it('validates list filters', () => {
      const ok = listApplicationsQuery.safeParse({
        status: ApplicationStatus.PENDING,
        postId: '11111111-1111-4111-8111-111111111111',
      });
      assert.equal(ok.success, true);
      assert.equal(ok.data.page, 1);

      assert.equal(listApplicationsQuery.safeParse({ status: 'OPEN' }).success, false);
      assert.equal(listApplicationsQuery.safeParse({ postId: 'nope' }).success, false);
    });

    it('validates appId and the status enum', () => {
      assert.equal(applicationIdParams.safeParse({ appId: 'x' }).success, false);
      assert.equal(applicationStatusSchema.safeParse({ status: ApplicationStatus.WITHDRAWN }).success, true);
      assert.equal(applicationStatusSchema.safeParse({ status: 'CANCELLED' }).success, false);
    });
  });
});
