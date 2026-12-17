import { z } from 'zod';
import { ProviderDocStatus, trade_types } from '@prisma/client';
import { PRICE_LIMITS } from '../utils/constants.js';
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
  enumField,
  parseNumberInput,
} from './common.js';

// Params & queries
export const providerIdParams = uuidParams('providerId');

export const providerDocParams = uuidParams('providerId', 'docId');

export const myDocParams = uuidParams('docId');

export const portfolioParams = uuidParams('pid');

export const portfolioImageParams = uuidParams('pid', 'imageId');

export const searchProvidersQuery = paginationQuery.extend({
  q: optionalText('Search text', 100),
  trade: enumField(Object.values(trade_types), 'trade').optional(),
  city: optionalText('City'),
  type: enumField(['worker', 'contracting_company'], 'type').optional(),
  minRating: z.preprocess(
    parseNumberInput(true),
    z
      .number({ error: 'minRating must be a number' })
      .min(0, 'minRating must be between 0 and 5')
      .max(5, 'minRating must be between 0 and 5')
      .optional()
  ),
  maxHourlyRate: z.preprocess(
    parseNumberInput(true),
    z
      .number({ error: 'maxHourlyRate must be a number' })
      .positive('maxHourlyRate must be greater than 0')
      .max(
        PRICE_LIMITS.HOURLY_RATE_MAX,
        `maxHourlyRate must be at most ${PRICE_LIMITS.HOURLY_RATE_MAX.toLocaleString('en-US')} EGP`
      )
      .optional()
  ),
  doc_status: enumField(Object.values(ProviderDocStatus), 'doc_status').optional(),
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
