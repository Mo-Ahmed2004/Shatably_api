// (from, to) -> Prisma `where` part on created_at, ready to spread. Either side may be missing; {} when both are.
export const createdBetween = (from, to) => {
  if (!from && !to) return {};
  return { created_at: { ...(from && { gte: from }), ...(to && { lte: to }) } };
};
