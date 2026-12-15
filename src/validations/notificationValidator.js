import { z } from 'zod';
import { NotificationStatus } from '@prisma/client';
import { uuidParams, paginationQuery } from './common.js';

// Params
export const notificationIdParams = uuidParams('notificationId');

// Queries
export const listNotificationsQuery = paginationQuery.extend({
  status: z
    .enum(Object.values(NotificationStatus), {
      error: `status must be one of: ${Object.values(NotificationStatus).join(', ')}`,
    })
    .optional(),
});
