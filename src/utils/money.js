import { Prisma } from '@prisma/client';

// Decimal-safe money math (never use JS floats for amounts or platform fees)
export const feeAmount = (amount, feePercent) =>
  new Prisma.Decimal(amount).mul(feePercent).div(100).toDecimalPlaces(2);

export const totalAmount = (amount, feePercent) =>
  new Prisma.Decimal(amount).add(feeAmount(amount, feePercent)).toDecimalPlaces(2);

export const formatMoney = (decimal) => new Prisma.Decimal(decimal).toFixed(2);
