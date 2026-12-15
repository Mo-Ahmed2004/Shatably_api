import { z } from 'zod';
import { ContractStatus, MilestoneStatus } from '@prisma/client';
import { uuidParams, paginationQuery } from './common.js';

const statusOnlyBody = (prismaEnum) =>
  z.object({
    status: z.enum(Object.values(prismaEnum), {
      error: `status must be one of: ${Object.values(prismaEnum).join(', ')}`,
    }),
  });

// Params
export const contractIdParams = uuidParams('contractId');
export const milestoneParams = uuidParams('contractId', 'milestoneId');

// Queries
export const listContractsQuery = paginationQuery.extend({
  status: z
    .enum(Object.values(ContractStatus), {
      error: `status must be one of: ${Object.values(ContractStatus).join(', ')}`,
    })
    .optional(),
});

// Status
export const contractStatusSchema = statusOnlyBody(ContractStatus);
export const milestoneStatusSchema = statusOnlyBody(MilestoneStatus);
