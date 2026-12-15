import * as paymentService from '../services/payments.js';

// List
export const listPayments = async (req, res) => {
  const data = await paymentService.listPayments(req.user, req.query);
  res.status(200).json({ status: 'success', data });
};

// Proof upload & retrieval
export const uploadProof = async (req, res) => {
  const data = await paymentService.uploadProof(req.user, req.params.paymentId, req.file);
  res.status(200).json({ status: 'success', data });
};

export const getProofFile = async (req, res) => {
  const url = await paymentService.getProofFile(req.user, req.params.paymentId);
  res.redirect(302, url);
};

// Admin verification
export const reviewPayment = async (req, res) => {
  const data = await paymentService.reviewPayment(req.user, req.params.paymentId, req.body);
  res.status(200).json({ status: 'success', data });
};
