import { z } from 'zod';
import { ContractStatus, MilestoneStatus } from '@prisma/client';
import { uuidParams, paginationQuery, statusBody } from './common.js';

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
export const contractStatusSchema = statusBody(ContractStatus);
export const milestoneStatusSchema = statusBody(MilestoneStatus);
