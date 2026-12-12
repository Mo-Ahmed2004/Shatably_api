// { page, limit } -> Prisma { skip, take }
export const toPage = ({ page, limit }) => ({ skip: (page - 1) * limit, take: limit });

// Builds the `meta` block of every paginated response: { items, meta: { page, limit, total, pages } }
export const pageMeta = ({ page, limit }, total) => ({
  page,
  limit,
  total,
  pages: Math.ceil(total / limit),
});
