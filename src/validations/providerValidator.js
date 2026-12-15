import { z } from 'zod';
import { ProviderDocStatus, trade_types } from '@prisma/client';
import {
  providerProfileFields,
  workerFields,
  companyFields,
  uuidParams,
  paginationQuery,
  requiredText,
  optionalText,
  sortField,
  statusBody,
} from './common.js';

// Params & queries
export const providerIdParams = uuidParams('providerId');

export const providerDocParams = uuidParams('providerId', 'docId');

export const myDocParams = uuidParams('docId');

export const portfolioParams = uuidParams('pid');

export const portfolioImageParams = uuidParams('pid', 'imageId');

export const searchProvidersQuery = paginationQuery.extend({
  q: optionalText('Search text', 100),
  trade: z.enum(Object.values(trade_types)).optional(),
  city: optionalText('City'),
  type: z.enum(['worker', 'contracting_company']).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  maxHourlyRate: z.coerce.number().positive().optional(),
  doc_status: z.enum(Object.values(ProviderDocStatus)).optional(),
  sort: sortField(['rating', 'hourly_rate', 'newest']),
  forPost: z.uuid('forPost must be a valid id').optional(), // invite screen flags (owning client only)
});

// Body
export const updateProviderSchema = z
  .object({
    ...providerProfileFields,
    ...workerFields,
    ...companyFields,
  })
  .partial()
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');

export const docStatusSchema = statusBody(ProviderDocStatus);

// Portfolio
export const createPortfolioSchema = z.object({
  contract_id: z.uuid('contract_id must be a valid id'),
  title: requiredText('Title', 150),
  description: optionalText('Description', 2000),
});

export const updatePortfolioSchema = createPortfolioSchema
  .omit({ contract_id: true })
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');
