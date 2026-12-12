import prisma from '../config/DBconnection.js';

export const runInTransaction = (work) => prisma.$transaction(work);
