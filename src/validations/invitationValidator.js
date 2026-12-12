import { z } from 'zod';
import { InvitationStatus } from '@prisma/client';
import { uuidParams, paginationQuery, statusBody, optionalText } from './common.js';

// Params & queries
export const invitationIdParams = uuidParams('invId');

export const listInvitationsQuery = paginationQuery.extend({
  status: z
    .enum(Object.values(InvitationStatus), {
      error: `status must be one of: ${Object.values(InvitationStatus).join(', ')}`,
    })
    .optional(),
  postId: z.uuid('postId must be a valid id').optional(),
});

// Create
export const createInvitationSchema = z.object({
  provider_id: z.uuid('provider_id must be a valid id'),
  message: optionalText('Message', 1000),
});

// Status
export const invitationStatusSchema = statusBody(InvitationStatus);
