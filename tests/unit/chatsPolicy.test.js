import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ACTORS, ROLES } from '../../src/utils/constants.js';
import { AppError } from '../../src/utils/customError.js';
import { notificationScopeFor } from '../../src/policies/notifications.js';
import {
  relationToChat,
  canViewChat,
  chatScopeFor,
  canStartChat,
  counterpartOf,
} from '../../src/policies/chats.js';

const client = { u_id: 'client-1', role: ROLES.CLIENT };
const otherClient = { u_id: 'client-2', role: ROLES.CLIENT };
const provider = { u_id: 'prov-1', role: ROLES.PROVIDER };
const otherProvider = { u_id: 'prov-2', role: ROLES.PROVIDER };
const admin = { u_id: 'admin-1', role: ROLES.ADMIN };

const chat = {
  chat_id: 'chat-1',
  client_id: client.u_id,
  provider_id: provider.u_id,
  client: { user: { u_id: client.u_id, fname: 'Sara', lname: 'Hassan' } },
  provider: { user: { u_id: provider.u_id, fname: 'Omar', lname: 'Ali' } },
};

describe('chats & notifications policies', () => {
  describe('notificationScopeFor', () => {
    it('scopes strictly to viewer.u_id for every role including admin', () => {
      assert.deepEqual(notificationScopeFor(client), { recipient_id: client.u_id });
      assert.deepEqual(notificationScopeFor(provider), { recipient_id: provider.u_id });
      assert.deepEqual(notificationScopeFor(admin), { recipient_id: admin.u_id });
    });
  });

  describe('relationToChat & canViewChat', () => {
    it('identifies participants and never returns admin', () => {
      assert.equal(relationToChat(client, chat), ACTORS.PARTICIPANT);
      assert.equal(relationToChat(provider, chat), ACTORS.PARTICIPANT);
      assert.equal(relationToChat(otherClient, chat), ACTORS.NONE);
      assert.equal(relationToChat(otherProvider, chat), ACTORS.NONE);
      assert.equal(relationToChat(admin, chat), ACTORS.NONE);
      // Even if an admin somehow matched an ID, role guard still denies access
      assert.equal(relationToChat({ u_id: client.u_id, role: ROLES.ADMIN }, chat), ACTORS.NONE);
      assert.equal(relationToChat(null, chat), ACTORS.NONE);
      assert.equal(relationToChat(client, null), ACTORS.NONE);
    });

    it('allows only participants to view chat', () => {
      assert.equal(canViewChat(client, chat), true);
      assert.equal(canViewChat(provider, chat), true);
      assert.equal(canViewChat(otherClient, chat), false);
      assert.equal(canViewChat(otherProvider, chat), false);
      assert.equal(canViewChat(admin, chat), false);
    });
  });

  describe('chatScopeFor', () => {
    it('returns role-scoped filter for client and provider', () => {
      assert.deepEqual(chatScopeFor(client), { userId: client.u_id, role: ROLES.CLIENT });
      assert.deepEqual(chatScopeFor(provider), { userId: provider.u_id, role: ROLES.PROVIDER });
    });

    it('throws 403 AppError for admin and unknown roles', () => {
      for (const badViewer of [admin, { u_id: 'x', role: 'guest' }, null]) {
        assert.throws(
          () => chatScopeFor(badViewer),
          (err) => err instanceof AppError && err.statusCode === 403
        );
      }
    });
  });

  describe('canStartChat matrix', () => {
    it('client -> verified provider is allowed; client -> unverified provider is denied', () => {
      assert.equal(canStartChat(client, provider, { providerVerified: true }), true);
      assert.equal(canStartChat(client, provider, { providerVerified: false }), false);
      assert.equal(canStartChat(client, provider, {}), false);
    });

    it('provider -> client requires application or invitation', () => {
      assert.equal(canStartChat(provider, client, { hasApplicationOrInvitation: true }), true);
      assert.equal(canStartChat(provider, client, { hasApplicationOrInvitation: false }), false);
      assert.equal(canStartChat(provider, client, {}), false);
    });

    it('denies same role, self, and admin in any direction', () => {
      const fullCtx = { providerVerified: true, hasApplicationOrInvitation: true };
      assert.equal(canStartChat(client, otherClient, fullCtx), false);
      assert.equal(canStartChat(provider, otherProvider, fullCtx), false);
      assert.equal(canStartChat(client, client, fullCtx), false);
      assert.equal(canStartChat(admin, provider, fullCtx), false);
      assert.equal(canStartChat(admin, client, fullCtx), false);
      assert.equal(canStartChat(client, admin, fullCtx), false);
      assert.equal(canStartChat(provider, admin, fullCtx), false);
      assert.equal(canStartChat(null, provider, fullCtx), false);
      assert.equal(canStartChat(client, null, fullCtx), false);
    });
  });

  describe('counterpartOf', () => {
    it('returns the other participant for client and provider', () => {
      assert.deepEqual(counterpartOf(client, chat), {
        u_id: provider.u_id,
        user: chat.provider.user,
        role: ROLES.PROVIDER,
      });
      assert.deepEqual(counterpartOf(provider, chat), {
        u_id: client.u_id,
        user: chat.client.user,
        role: ROLES.CLIENT,
      });
      assert.equal(counterpartOf(otherClient, chat), null);
    });

    it('returns null u_id when counterpart account was deleted', () => {
      const closedChat = { ...chat, provider_id: null, provider: null };
      assert.deepEqual(counterpartOf(client, closedChat), {
        u_id: null,
        user: null,
        role: ROLES.PROVIDER,
      });
    });
  });
});
