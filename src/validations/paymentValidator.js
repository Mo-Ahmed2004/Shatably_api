import { z } from 'zod';
import { PaymentStatus } from '@prisma/client';
import { uuidParams, paginationQuery, statusBody } from './common.js';

// Params & queries
export const paymentIdParams = uuidParams('paymentId');

export const listPaymentsQuery = paginationQuery.extend({
  status: z
    .enum(Object.values(PaymentStatus), {
      error: `status must be one of: ${Object.values(PaymentStatus).join(', ')}`,
    })
    .optional(),
  contractId: z.uuid('contractId must be a valid id').optional(),
});

// Status
export const paymentStatusSchema = statusBody(PaymentStatus);
