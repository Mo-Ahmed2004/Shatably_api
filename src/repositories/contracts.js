import prisma from '../config/DBconnection.js';

// Created minimal in Phase 3 (accepting an application creates the contract); Phase 4 extends THIS file.

// Create
export const create = ({ app_id }, db = prisma) => db.contract.create({ data: { app_id } });
