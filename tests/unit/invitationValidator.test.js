import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { InvitationStatus } from '@prisma/client';
import {
  invitationIdParams,
  listInvitationsQuery,
  createInvitationSchema,
  invitationStatusSchema,
} from '../../src/validations/invitationValidator.js';

const ID = '11111111-1111-4111-8111-111111111111';

describe('invitationValidator', () => {
  it('requires a valid provider_id UUID', () => {
    assert.equal(createInvitationSchema.safeParse({ provider_id: ID }).success, true);

    const bad = createInvitationSchema.safeParse({ provider_id: 'prov-1' });
    assert.equal(bad.success, false);
    assert.equal(bad.error.issues[0].message, 'provider_id must be a valid id');

    assert.equal(createInvitationSchema.safeParse({}).success, false);
  });

  it('trims the message and caps it at 1000 characters', () => {
    const ok = createInvitationSchema.safeParse({ provider_id: ID, message: '  Join us  ' });
    assert.equal(ok.data.message, 'Join us');

    assert.equal(createInvitationSchema.safeParse({ provider_id: ID, message: 'a'.repeat(1000) }).success, true);
    const tooLong = createInvitationSchema.safeParse({ provider_id: ID, message: 'a'.repeat(1001) });
    assert.equal(tooLong.error.issues[0].message, 'Message must be at most 1000 characters');
  });

  it('validates the status enum (reason optional)', () => {
    assert.equal(
      invitationStatusSchema.safeParse({ status: InvitationStatus.DECLINED, reason: 'Busy' }).success,
      true
    );
    assert.equal(invitationStatusSchema.safeParse({ status: 'CANCELLED' }).success, false);
  });

  it('validates invId and the list filters', () => {
    assert.equal(invitationIdParams.safeParse({ invId: ID }).success, true);
    assert.equal(invitationIdParams.safeParse({ invId: '123' }).success, false);

    const query = listInvitationsQuery.safeParse({ status: InvitationStatus.PENDING, postId: ID, limit: '5' });
    assert.equal(query.success, true);
    assert.equal(query.data.limit, 5);
    assert.equal(listInvitationsQuery.safeParse({ status: 'OPEN' }).success, false);
  });
});
