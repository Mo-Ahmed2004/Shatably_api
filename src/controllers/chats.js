import * as chatService from '../services/chats.js';

// Chats
export const listChats = async (req, res) => {
  const data = await chatService.listChats(req.user);
  res.status(200).json({ status: 'success', data });
};

export const openChat = async (req, res) => {
  const { chat, created } = await chatService.openChat(req.user, req.body);
  res.status(created ? 201 : 200).json({ status: 'success', data: { chat } });
};

// Messages
export const listMessages = async (req, res) => {
  const data = await chatService.listMessages(req.user, req.params.chatId, req.query);
  res.status(200).json({ status: 'success', data });
};

export const sendMessage = async (req, res) => {
  const data = await chatService.sendMessage(req.user, req.params.chatId, req.body);
  res.status(201).json({ status: 'success', data });
};

export const markChatRead = async (req, res) => {
  const data = await chatService.markChatRead(req.user, req.params.chatId);
  res.status(200).json({ status: 'success', data });
};
