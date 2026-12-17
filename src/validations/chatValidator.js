import { z } from 'zod';
import { PAGINATION } from '../utils/constants.js';
import { uuidParams, requiredText, parseNumberInput } from './common.js';

// Params
export const chatIdParams = uuidParams('chatId');

// Queries
export const listMessagesQuery = z.object({
  before: z.coerce.date({ error: 'before must be a valid date' }).optional(),
  limit: z.preprocess(
    parseNumberInput(true),
    z
      .number({ error: 'limit must be a whole number' })
      .int('limit must be a whole number')
      .min(1, 'limit must be at least 1')
      .max(PAGINATION.MAX_LIMIT, `limit must be at most ${PAGINATION.MAX_LIMIT}`)
      .default(PAGINATION.CHAT_MESSAGES_LIMIT)
  ),
});

// Bodies
export const openChatSchema = z
  .object({
    provider_id: z.uuid('provider_id must be a valid id').optional(),
    client_id: z.uuid('client_id must be a valid id').optional(),
  })
  .refine(
    (b) => Boolean(b.provider_id) !== Boolean(b.client_id),
    { message: 'Send exactly one of provider_id or client_id' }
  );

export const sendMessageSchema = z.object({
  content: requiredText('Message', 4000),
});
