// ─── Milestone rules shared by the application validator and the applications service ───
// Amounts may be numbers or Prisma Decimals (stored rows), so everything goes through Number().

// Half a cent: tolerates floating-point noise on Decimal(12,2) money values
const MONEY_TOLERANCE = 0.005;

// The sum of the milestone amounts must equal the bid
export const milestonesSumToBid = (milestones, bid) => {
  const total = milestones.reduce((sum, m) => sum + Number(m.amount), 0);
  return Math.abs(total - Number(bid)) < MONEY_TOLERANCE;
};

// Every milestone must be due on or after the work's start date
export const milestonesDueAfterStart = (milestones, startDate) =>
  milestones.every((m) => new Date(m.due_date) >= new Date(startDate));
