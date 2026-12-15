import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  chatIdParams,
  openChatSchema,
  listMessagesQuery,
  sendMessageSchema,
} from '../../src/validations/chatValidator.js';

const validUuid1 = '11111111-1111-4111-8111-111111111111';
const validUuid2 = '22222222-2222-4222-8222-222222222222';

describe('chatValidator', () => {
  describe('chatIdParams', () => {
    it('accepts a valid UUID and rejects invalid IDs', () => {
      assert.deepEqual(chatIdParams.parse({ chatId: validUuid1 }), { chatId: validUuid1 });
      assert.equal(chatIdParams.safeParse({ chatId: 'bad-id' }).success, false);
    });
  });

  describe('openChatSchema', () => {
    it('accepts exactly one of provider_id or client_id', () => {
      assert.deepEqual(openChatSchema.parse({ provider_id: validUuid1 }), {
        provider_id: validUuid1,
      });
      assert.deepEqual(openChatSchema.parse({ client_id: validUuid2 }), {
        client_id: validUuid2,
      });
    });

    it('rejects neither, both, or invalid UUIDs', () => {
      const neither = openChatSchema.safeParse({});
      assert.equal(neither.success, false);
      assert.match(neither.error.issues[0].message, /exactly one/i);

      const both = openChatSchema.safeParse({ provider_id: validUuid1, client_id: validUuid2 });
      assert.equal(both.success, false);
      assert.match(both.error.issues[0].message, /exactly one/i);

      assert.equal(openChatSchema.safeParse({ provider_id: 'not-a-uuid' }).success, false);
      assert.equal(openChatSchema.safeParse({ client_id: 'not-a-uuid' }).success, false);
    });
  });

  describe('listMessagesQuery', () => {
    it('defaults limit to 30 and coerces valid before date', () => {
      assert.deepEqual(listMessagesQuery.parse({}), { limit: 30 });

      const iso = '2026-05-10T12:00:00.000Z';
      const parsed = listMessagesQuery.parse({ before: iso, limit: '15' });
      assert.equal(parsed.limit, 15);
      assert.ok(parsed.before instanceof Date);
      assert.equal(parsed.before.toISOString(), iso);
    });

    it('rejects invalid before date and out-of-range limit', () => {
      assert.equal(listMessagesQuery.safeParse({ before: 'not-a-date' }).success, false);
      assert.equal(listMessagesQuery.safeParse({ limit: 0 }).success, false);
      assert.equal(listMessagesQuery.safeParse({ limit: 101 }).success, false);
    });
  });

  describe('sendMessageSchema', () => {
    it('trims valid content and accepts up to 4000 characters', () => {
      assert.deepEqual(sendMessageSchema.parse({ content: '  Hello there!  ' }), {
        content: 'Hello there!',
      });

      const maxMsg = 'a'.repeat(4000);
      assert.equal(sendMessageSchema.parse({ content: maxMsg }).content.length, 4000);
    });

    it('rejects empty, whitespace-only, and 4001-character messages', () => {
      assert.equal(sendMessageSchema.safeParse({ content: '' }).success, false);
      assert.equal(sendMessageSchema.safeParse({ content: '   ' }).success, false);
      assert.equal(sendMessageSchema.safeParse({ content: 'a'.repeat(4001) }).success, false);
    });
  });
});
