import prisma from '../config/DBconnection.js';

// Projections
const portfolioInclude = {
  images: { select: { id: true, image_url: true } },
  contractPortfolio: { select: { contract_id: true } },
};

const portfolioOwnerInclude = {
  ...portfolioInclude,
  contractPortfolio: {
    select: {
      contract_id: true,
      contract: { select: { application: { select: { provider_id: true } } } },
    },
  },
};

// Find / List
// Newest contract first (portfolio items have no timestamp of their own)
export const listForProvider = (provider_id, db = prisma) =>
  db.portfolioItem.findMany({
    where: { contractPortfolio: { contract: { application: { provider_id } } } },
    include: portfolioInclude,
    orderBy: [{ contractPortfolio: { contract: { created_at: 'desc' } } }, { pid: 'asc' }],
  });

export const findWithOwner = (pid, db = prisma) =>
  db.portfolioItem.findUnique({ where: { pid }, include: portfolioOwnerInclude });

export const countImages = (pid, db = prisma) => db.portfolioItemImage.count({ where: { pid } });

export const findImage = (id, db = prisma) =>
  db.portfolioItemImage.findUnique({ where: { id } });

// Create / Update / Delete
export const create = ({ contract_id, title, description, imageUrls }, db = prisma) =>
  db.portfolioItem.create({
    data: {
      title,
      description,
      images: { create: imageUrls.map((image_url) => ({ image_url })) },
      contractPortfolio: { create: { contract_id } },
    },
    include: portfolioInclude,
  });

export const update = (pid, data, db = prisma) =>
  db.portfolioItem.update({ where: { pid }, data, include: portfolioInclude });

// Images and the contract link are removed by the DB cascade
export const remove = (pid, db = prisma) => db.portfolioItem.delete({ where: { pid } });

// Images
export const addImages = (pid, imageUrls, db = prisma) =>
  db.portfolioItemImage.createMany({ data: imageUrls.map((image_url) => ({ pid, image_url })) });

export const deleteImage = (id, db = prisma) => db.portfolioItemImage.delete({ where: { id } });
