import { AdminRole } from '@prisma/client';
import prisma, { disconnectDB } from '../src/config/DBconnection.js';
import { STORAGE } from '../src/utils/constants.js';
import { deleteFiles } from '../src/utils/storage.js';
import logger from '../src/utils/logger.js';

const purgeLogger = logger.child({ layer: 'seed', module: 'purge-non-super-admins' });

const nonSuperAdminWhere = {
  OR: [
    { admin: { is: null } },
    { admin: { is: { role: { not: AdminRole.SUPER_ADMIN } } } },
  ],
};

const applicationsForUsers = (userIds) => ({
  OR: [
    { provider_id: { in: userIds } },
    { jobPost: { posted_by: { in: userIds } } },
  ],
});

const collectFootprint = async (userIds, db) => {
  const applicationsWhere = applicationsForUsers(userIds);

  const [contracts, paymentProofs, postPhotos, providerDocs] = await Promise.all([
    db.contract.findMany({
      where: { application: applicationsWhere },
      select: {
        c_id: true,
        contractPortfolio: {
          select: {
            pid: true,
            portfolioItem: { select: { images: { select: { image_url: true } } } },
          },
        },
      },
    }),
    db.payment.findMany({
      where: {
        verification_img: { not: null },
        milestone: { application: applicationsWhere },
      },
      select: { verification_img: true },
    }),
    db.jobPostPhoto.findMany({
      where: { jobPost: { posted_by: { in: userIds } } },
      select: { photo_url: true },
    }),
    db.providerVerificationDoc.findMany({
      where: { provider_id: { in: userIds } },
      select: { file_url: true },
    }),
  ]);

  const portfolioLinks = contracts.map((c) => c.contractPortfolio).filter(Boolean);

  return {
    contractIds: contracts.map((c) => c.c_id),
    portfolioIds: portfolioLinks.map((link) => link.pid),
    publicKeys: [
      ...postPhotos.map((p) => p.photo_url),
      ...portfolioLinks.flatMap((link) => link.portfolioItem.images.map((img) => img.image_url)),
    ],
    privateKeys: [
      ...providerDocs.map((d) => d.file_url),
      ...paymentProofs.map((p) => p.verification_img),
    ],
  };
};

export const purgeNonSuperAdmins = async ({
  db = prisma,
  dryRun = false,
  cleanupStorage = true,
} = {}) => {
  const result = await db.$transaction(async (tx) => {
    const keptSuperAdmins = await tx.admin.count({
      where: { role: AdminRole.SUPER_ADMIN },
    });

    const usersToDelete = await tx.user.findMany({
      where: nonSuperAdminWhere,
      select: { u_id: true },
    });

    const userIds = usersToDelete.map((u) => u.u_id);

    if (userIds.length === 0) {
      return {
        dryRun,
        keptSuperAdmins,
        deletedUsers: 0,
        deletedPayments: 0,
        deletedPortfolios: 0,
        deletedContracts: 0,
        deletedChats: 0,
        publicKeys: [],
        privateKeys: [],
      };
    }

    const applicationsWhere = applicationsForUsers(userIds);
    const chatsWhere = {
      OR: [
        { client_id: { in: userIds } },
        { provider_id: { in: userIds } },
        { client_id: null, provider_id: null },
      ],
    };

    const { contractIds, portfolioIds, publicKeys, privateKeys } = await collectFootprint(
      userIds,
      tx
    );

    if (dryRun) {
      const [payments, chats] = await Promise.all([
        tx.payment.count({ where: { milestone: { application: applicationsWhere } } }),
        tx.chat.count({ where: chatsWhere }),
      ]);

      return {
        dryRun,
        keptSuperAdmins,
        deletedUsers: userIds.length,
        deletedPayments: payments,
        deletedPortfolios: portfolioIds.length,
        deletedContracts: contractIds.length,
        deletedChats: chats,
        publicKeys,
        privateKeys,
      };
    }

    // Order matters: Payment -> Milestone and Contract -> JobApplication are onDelete: Restrict.
    // PortfolioItem is linked via ContractPortfolio, so removing PortfolioItem first avoids orphans.
    const { count: deletedPayments } = await tx.payment.deleteMany({
      where: { milestone: { application: applicationsWhere } },
    });

    const { count: deletedPortfolios } =
      portfolioIds.length > 0
        ? await tx.portfolioItem.deleteMany({ where: { pid: { in: portfolioIds } } })
        : { count: 0 };

    const { count: deletedContracts } =
      contractIds.length > 0
        ? await tx.contract.deleteMany({ where: { c_id: { in: contractIds } } })
        : { count: 0 };

    // Chat -> Client/Provider is onDelete: SetNull, so remove chats involving deleted users
    // (and any already orphaned chats) explicitly; Message rows cascade from Chat.
    const { count: deletedChats } = await tx.chat.deleteMany({ where: chatsWhere });

    // Deleting users cascades to Admin, Client, Provider, JobPost, JobPostTrade, JobPostPhoto,
    // JobApplication, JobInvitation, Milestone, Review, ProviderVerificationDoc, ProviderTrade,
    // ContractingCompany, Worker, Notification, RefreshToken, PasswordResetToken.
    const { count: deletedUsers } = await tx.user.deleteMany({
      where: { u_id: { in: userIds } },
    });

    return {
      dryRun,
      keptSuperAdmins,
      deletedUsers,
      deletedPayments,
      deletedPortfolios,
      deletedContracts,
      deletedChats,
      publicKeys,
      privateKeys,
    };
  }, { maxWait: 30000, timeout: 60000 });

  if (!dryRun && cleanupStorage) {
    // Storage cleanup only after the DB commit; failures are logged inside deleteFiles, never thrown
    await Promise.all([
      deleteFiles(result.publicKeys, STORAGE.VISIBILITY.PUBLIC),
      deleteFiles(result.privateKeys, STORAGE.VISIBILITY.PRIVATE),
    ]);
  }

  const summary = {
    dryRun: result.dryRun,
    keptSuperAdmins: result.keptSuperAdmins,
    users: result.deletedUsers,
    payments: result.deletedPayments,
    portfolios: result.deletedPortfolios,
    contracts: result.deletedContracts,
    chats: result.deletedChats,
    publicFiles: result.publicKeys.length,
    privateFiles: result.privateKeys.length,
  };

  purgeLogger.info(
    summary,
    dryRun ? 'Dry run complete (no records deleted)' : 'Non-super-admin users purged'
  );

  return summary;
};

// Run only when executed directly (not when imported by tests)
const isDirectRun = process.argv[1]
  ?.replace(/\\/g, '/')
  .endsWith('prisma/purge-non-super-admins.js');

if (isDirectRun) {
  const dryRun = process.argv.includes('--dry-run');
  try {
    await purgeNonSuperAdmins({ dryRun });
  } catch (err) {
    purgeLogger.error({ err: { message: err.message } }, 'Purge failed');
    process.exitCode = 1;
  } finally {
    await disconnectDB();
  }
}
