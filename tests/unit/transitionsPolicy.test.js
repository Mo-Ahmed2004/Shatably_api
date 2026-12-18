import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TRANSITIONS, allowedNextStatuses, assertTransition } from '../../src/policies/transitions.js';
import { ACTORS } from '../../src/utils/constants.js';

const ALL_ACTORS = Object.values(ACTORS);

// Flatten the table into [entity, from, to, actors] rows
const rows = Object.entries(TRANSITIONS).flatMap(([entity, machine]) =>
  Object.entries(machine).flatMap(([from, targets]) =>
    Object.entries(targets).map(([to, actors]) => [entity, from, to, actors])
  )
);

describe('policies/transitions', () => {
  it('covers every entity from the plan', () => {
    assert.deepEqual(Object.keys(TRANSITIONS).sort(), [
      'application',
      'contract',
      'invitation',
      'jobPost',
      'milestone',
      'payment',
      'providerDocs',
      'review',
      'user',
    ]);
  });

  it('is deeply frozen', () => {
    assert.ok(Object.isFrozen(TRANSITIONS));
    assert.ok(Object.isFrozen(TRANSITIONS.jobPost.OPEN));
    assert.ok(Object.isFrozen(TRANSITIONS.jobPost.OPEN.CANCELLED));
  });

  it('only uses actors from ACTORS', () => {
    for (const [, , , actors] of rows) {
      for (const actor of actors) assert.ok(ALL_ACTORS.includes(actor), `unknown actor ${actor}`);
    }
  });

  describe('assertTransition (table-driven)', () => {
    for (const [entity, from, to, actors] of rows) {
      it(`${entity}: ${from} → ${to}`, () => {
        for (const actor of ALL_ACTORS) {
          if (actors.includes(actor)) {
            assert.doesNotThrow(() => assertTransition(entity, from, to, actor));
          } else {
            assert.throws(
              () => assertTransition(entity, from, to, actor),
              (err) =>
                err.statusCode === 403 &&
                err.message === 'You do not have permission to perform this action'
            );
          }
        }
      });
    }
  });

  it('throws 409 with a descriptive message for a transition that does not exist', () => {
    assert.throws(
      () => assertTransition('application', 'REJECTED', 'ACCEPTED', ACTORS.ADMIN),
      (err) => err.statusCode === 409 && err.message === 'Cannot change application from REJECTED to ACCEPTED'
    );
    // terminal state: no outgoing transitions at all
    assert.throws(
      () => assertTransition('jobPost', 'COMPLETED', 'OPEN', ACTORS.ADMIN),
      (err) => err.statusCode === 409 && /Cannot change jobPost from COMPLETED to OPEN/.test(err.message)
    );
  });

  it('throws 409 "Already X" when from === to', () => {
    assert.throws(
      () => assertTransition('user', 'ACTIVE', 'ACTIVE', ACTORS.ADMIN),
      (err) => err.statusCode === 409 && err.message === 'Already ACTIVE'
    );
  });

  it('throws on an unknown entity (programming error)', () => {
    assert.throws(() => assertTransition('nope', 'A', 'B', ACTORS.ADMIN), /Unknown transition entity/);
  });

  describe('allowedNextStatuses', () => {
    it('returns the exact lists per actor', () => {
      assert.deepEqual(allowedNextStatuses('jobPost', 'OPEN', ACTORS.OWNER), ['CANCELLED']);
      assert.deepEqual(allowedNextStatuses('jobPost', 'OPEN', ACTORS.ADMIN), ['BANNED']);
      assert.deepEqual(allowedNextStatuses('jobPost', 'IN_PROGRESS', ACTORS.ADMIN), ['CANCELLED', 'BANNED']);
      assert.deepEqual(allowedNextStatuses('application', 'PENDING', ACTORS.OWNER), ['ACCEPTED', 'REJECTED']);
      assert.deepEqual(allowedNextStatuses('application', 'PENDING', ACTORS.APPLICANT), ['WITHDRAWN']);
      assert.deepEqual(allowedNextStatuses('contract', 'ACTIVE', ACTORS.ADMIN), ['TERMINATED']);
      assert.deepEqual(allowedNextStatuses('milestone', 'SUBMITTED', ACTORS.CLIENT), ['COMPLETED', 'REJECTED']);
      assert.deepEqual(allowedNextStatuses('milestone', 'PENDING', ACTORS.PROVIDER), ['IN_PROGRESS', 'SUBMITTED']);
      assert.deepEqual(allowedNextStatuses('milestone', 'PENDING', ACTORS.ADMIN), []);
      assert.deepEqual(allowedNextStatuses('milestone', 'SUBMITTED', ACTORS.ADMIN), []);
      assert.deepEqual(allowedNextStatuses('payment', 'PENDING_VERIFICATION', ACTORS.ADMIN), ['COMPLETED', 'REJECTED']);
      assert.deepEqual(allowedNextStatuses('user', 'SUSPENDED', ACTORS.ADMIN), ['ACTIVE', 'BANNED']);
      assert.deepEqual(allowedNextStatuses('invitation', 'PENDING', ACTORS.INVITEE), ['DECLINED']);
    });

    it('returns [] for terminal states or unrelated actors', () => {
      assert.deepEqual(allowedNextStatuses('contract', 'COMPLETED', ACTORS.ADMIN), []);
      assert.deepEqual(allowedNextStatuses('payment', 'COMPLETED', ACTORS.ADMIN), []);
      assert.deepEqual(allowedNextStatuses('user', 'ACTIVE', ACTORS.CLIENT), []);
      assert.deepEqual(allowedNextStatuses('payment', 'UNPAID', ACTORS.ADMIN), []);
    });
  });
});
