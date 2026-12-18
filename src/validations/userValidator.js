import { z } from 'zod';
import { UserStatus } from '@prisma/client';
import { ROLES } from '../utils/constants.js';
import {
  userProfileFields,
  uuidParams,
  paginationQuery,
  optionalText,
  statusBody,
  enumField,
  currentPasswordField,
} from './common.js';

// Params & queries
export const userIdParams = uuidParams('userId');

export const listUsersQuery = paginationQuery.extend({
  role: enumField(Object.values(ROLES), 'role').optional(),
  status: enumField(Object.values(UserStatus), 'status').optional(),
  q: optionalText('Search text', 100),
});

// Body
export const updateMeSchema = z
  .object(userProfileFields)
  .partial()
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');

export const deleteMeSchema = z
  .object(
    { password: currentPasswordField() },
    {
      error: (issue) =>
        issue.code === 'invalid_type'
          ? 'Provide your password to confirm account deletion'
          : undefined,
    }
  )
  .strict();

export const userStatusSchema = statusBody(UserStatus);
