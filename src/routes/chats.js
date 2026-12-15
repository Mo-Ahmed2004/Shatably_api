import express from 'express';
import { verifyAuth, allowedTo } from '../middlewares/authMiddleware.js';
import validate from '../middlewares/validatorMiddleware.js';
import { ROLES } from '../utils/constants.js';
import {
  chatIdParams,
  openChatSchema,
  listMessagesQuery,
  sendMessageSchema,
} from '../validations/chatValidator.js';
import {
  listChats,
  openChat,
  listMessages,
  sendMessage,
  markChatRead,
} from '../controllers/chats.js';

const router = express.Router();

// Rule 6: admins cannot access chats at all (every route returns 403 for admins)
router.use(verifyAuth, allowedTo(ROLES.CLIENT, ROLES.PROVIDER));

/**
 * @desc   List authenticated user's chats with counterpart summary, last message, and unread count
 * @route  GET /api/v1/chats
 * @access Private (Client, Provider)
 */
router.get('/', listChats);

/**
 * @desc   Open or get an existing chat with a counterpart (idempotent)
 * @route  POST /api/v1/chats
 * @access Private (Client, Provider)
 */
router.post('/', validate({ body: openChatSchema }), openChat);

/**
 * @desc   List messages in a chat with cursor pagination (newest first)
 * @route  GET /api/v1/chats/:chatId/messages
 * @access Private (Client, Provider)
 */
router.get(
  '/:chatId/messages',
  validate({ params: chatIdParams, query: listMessagesQuery }),
  listMessages
);

/**
 * @desc   Send a message in a chat
 * @route  POST /api/v1/chats/:chatId/messages
 * @access Private (Client, Provider)
 */
router.post(
  '/:chatId/messages',
  validate({ params: chatIdParams, body: sendMessageSchema }),
  sendMessage
);

/**
 * @desc   Mark the counterpart's unread messages and related NEW_MESSAGE notifications as read
 * @route  PATCH /api/v1/chats/:chatId/read
 * @access Private (Client, Provider)
 */
router.patch('/:chatId/read', validate({ params: chatIdParams }), markChatRead);

export default router;
