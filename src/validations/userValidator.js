import { z } from 'zod';
import { UserStatus } from '@prisma/client';
import { ROLES } from '../utils/constants.js';
import {
  userProfileFields,
  uuidParams,
  paginationQuery,
  optionalText,
  statusBody,
} from './common.js';

// Params & queries
export const userIdParams = uuidParams('userId');

export const listUsersQuery = paginationQuery.extend({
  role: z.enum(Object.values(ROLES)).optional(),
  status: z.enum(Object.values(UserStatus)).optional(),
  q: optionalText('Search text', 100),
});

// Body
export const updateMeSchema = z
  .object(userProfileFields)
  .partial()
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');

export const userStatusSchema = statusBody(UserStatus);
