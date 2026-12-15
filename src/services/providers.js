import { NotificationType, ProviderDocStatus } from '@prisma/client';
import * as providerRepo from '../repositories/providers.js';
import * as postRepo from '../repositories/posts.js';
import * as applicationRepo from '../repositories/applications.js';
import * as invitationRepo from '../repositories/invitations.js';
import * as contractRepo from '../repositories/contracts.js';
import * as portfolioRepo from '../repositories/portfolio.js';
import { runInTransaction } from '../repositories/transaction.js';
import { formatProviderProfile } from './accounts.js';
import { notify } from './notifications.js';
import { formatPortfolioItem } from './portfolio.js';
import {
  canViewProvider,
  canSeeContact,
  canViewDocs,
  providerPermissions,
  providerScopeFor,
} from '../policies/providers.js';
import { relationToPost } from '../policies/posts.js';
import { assertTransition } from '../policies/transitions.js';
import { ACTORS, PORTFOLIO_PREVIEW_LIMIT, ROLES, STORAGE } from '../utils/constants.js';
import { AppError, NotFoundError } from '../utils/customError.js';
import { pick } from '../utils/object.js';
import { pageMeta } from '../utils/pagination.js';
import { saveFile, deleteFile, deleteFiles, signedReadUrl } from '../utils/storage.js';
import logger from '../utils/logger.js';

const providerLogger = logger.child({ layer: 'service', module: 'providers' });

const WORKER_FIELD_NAMES = Object.freeze(['hourly_rate', 'availability', 'experience']);
const COMPANY_FIELD_NAMES = Object.freeze(['name', 'rep_title', 'found_at']);
const FORBIDDEN_MESSAGE = 'You do not have permission to perform this action';

// Formatting
const formatProvider = (record, { includeContact = false } = {}) => {
  const { user, ...providerPart } = record;
  const profile = formatProviderProfile(providerPart);
  if (!user) return profile;

  const { email, phone_num, ...publicUser } = user;
  return {
    ...publicUser,
    ...(includeContact ? { email, phone_num } : {}),
    ...profile,
  };
};

// `?forPost=` (the invite screen): only the owning client gets the per-provider flags.
// Anyone else, or an unknown post, gets the plain search (no flags, no error).
const loadInviteContext = async (viewer, postId) => {
  if (!postId) return null;

  const post = await postRepo.findById(postId);
  if (!post || relationToPost(viewer, post) !== ACTORS.OWNER) return null;

  const [invited, applied] = await Promise.all([
    invitationRepo.listProviderIdsForPost(postId),
    applicationRepo.listProviderIdsForPost(postId),
  ]);
  return {
    postStatus: post.status,
    invitedIds: new Set(invited.map(({ provider_id }) => provider_id)),
    appliedIds: new Set(applied.map(({ provider_id }) => provider_id)),
  };
};

// Queries
export const searchProviders = async (viewer, query) => {
  const { forPost, ...filters } = query;
  const [{ items, total }, inviteCtx] = await Promise.all([
    providerRepo.search({ ...filters, ...providerScopeFor(viewer) }),
    loadInviteContext(viewer, forPost),
  ]);

  return {
    items: items.map((item) => {
      const card = formatProvider(item, { includeContact: false });
      if (!inviteCtx) return card;

      const alreadyInvited = inviteCtx.invitedIds.has(item.u_id);
      const alreadyApplied = inviteCtx.appliedIds.has(item.u_id);
      return {
        ...card,
        alreadyInvited,
        alreadyApplied,
        permissions: providerPermissions(viewer, item, {
          forPostOwned: true,
          postStatus: inviteCtx.postStatus,
          alreadyInvited,
          alreadyApplied,
        }),
      };
    }),
    meta: pageMeta(query, total),
  };
};

export const getProvider = async (viewer, providerId) => {
  const provider = await providerRepo.findProfileById(providerId);
  if (!provider || !canViewProvider(viewer, provider)) {
    throw new NotFoundError('Provider');
  }

  const [hasContract, portfolio] = await Promise.all([
    viewer?.role === ROLES.CLIENT ? contractRepo.existsBetween(viewer.u_id, providerId) : false,
    portfolioRepo.listForProvider(providerId),
  ]);
  const includeContact = canSeeContact(viewer, provider, { hasContract });
  return {
    provider: formatProvider(provider, { includeContact }),
    portfolio: portfolio.slice(0, PORTFOLIO_PREVIEW_LIMIT).map(formatPortfolioItem),
    portfolioCount: portfolio.length,
    permissions: providerPermissions(viewer, provider),
  };
};

// Profile mutations
export const updateMyProfile = async (viewer, body) => {
  const existing = await providerRepo.findProfileById(viewer.u_id);
  if (!existing) throw new NotFoundError('Provider');

  const subtype = existing.worker ? 'worker' : 'contracting_company';
  const hasWorkerField = WORKER_FIELD_NAMES.some((key) => body[key] !== undefined);
  const hasCompanyField = COMPANY_FIELD_NAMES.some((key) => body[key] !== undefined);

  if (subtype === 'contracting_company' && hasWorkerField) {
    throw new AppError('hourly_rate, availability and experience can only be set for workers', 400);
  }
  if (subtype === 'worker' && hasCompanyField) {
    throw new AppError('name, rep_title and found_at can only be set for contracting companies', 400);
  }

  const providerData = pick(body, ['description']);
  const subtypeData = pick(
    body,
    subtype === 'worker' ? WORKER_FIELD_NAMES : COMPANY_FIELD_NAMES
  );

  const updated = await providerRepo.updateProfile(viewer.u_id, {
    providerData,
    trades: body.trades,
    subtype,
    subtypeData,
  });

  providerLogger.info({ providerId: viewer.u_id, fields: Object.keys(body) }, 'Provider profile updated');
  return formatProvider(updated, { includeContact: true });
};

// Verification documents
export const listDocs = async (viewer, providerId) => {
  if (!canViewDocs(viewer)) {
    throw new AppError(FORBIDDEN_MESSAGE, 403);
  }

  const docs = await providerRepo.listDocs(providerId);
  return docs.map((doc) => ({
    id: doc.id,
    uploaded_at: doc.uploaded_at,
    downloadUrl: `/api/v1/providers/${providerId}/docs/${doc.id}/file`,
  }));
};

export const getDocFile = async (viewer, providerId, docId) => {
  if (!canViewDocs(viewer)) {
    throw new AppError(FORBIDDEN_MESSAGE, 403);
  }

  const doc = await providerRepo.findDoc(docId);
  if (!doc || doc.provider_id !== providerId) {
    throw new NotFoundError('Document');
  }

  return signedReadUrl(doc.file_url);
};

export const uploadDocs = async (viewer, files) => {
  if (!files || files.length === 0) {
    throw new AppError('Upload at least one document', 400);
  }

  const provider = await providerRepo.findProfileById(viewer.u_id);
  if (!provider) throw new NotFoundError('Provider');

  const keys = [];
  try {
    for (const file of files) {
      const { key } = await saveFile(file.buffer, {
        folder: STORAGE.FOLDERS.PROVIDER_DOCS,
        originalName: file.originalname,
        mimeType: file.mimetype,
        visibility: STORAGE.VISIBILITY.PRIVATE,
      });
      keys.push(key);
    }

    const docs = await runInTransaction(async (tx) => {
      const created = await providerRepo.createDocs(viewer.u_id, keys, tx);
      if (provider.doc_status === ProviderDocStatus.REJECTED) {
        assertTransition(
          'providerDocs',
          ProviderDocStatus.REJECTED,
          ProviderDocStatus.PENDING,
          ACTORS.SYSTEM
        );
        await providerRepo.updateDocStatus(
          viewer.u_id,
          {
            from: ProviderDocStatus.REJECTED,
            doc_status: ProviderDocStatus.PENDING,
            verified_by_admin_id: null,
            verified_at: null,
          },
          tx
        );
      }
      return created;
    });

    providerLogger.info(
      { providerId: viewer.u_id, count: keys.length },
      'Verification documents uploaded'
    );
    return docs.map((doc) => ({ id: doc.id, uploaded_at: doc.uploaded_at }));
  } catch (err) {
    if (keys.length > 0) {
      await deleteFiles(keys, STORAGE.VISIBILITY.PRIVATE);
    }
    throw err;
  }
};

export const deleteDoc = async (viewer, docId) => {
  const doc = await providerRepo.findDoc(docId);
  if (!doc || doc.provider_id !== viewer.u_id) {
    throw new NotFoundError('Document');
  }

  const provider = await providerRepo.findProfileById(viewer.u_id);
  if (!provider) throw new NotFoundError('Provider');

  if (provider.doc_status === ProviderDocStatus.APPROVED) {
    throw new AppError('Verification documents cannot be deleted after approval', 409);
  }

  await providerRepo.deleteDoc(docId);
  await deleteFile(doc.file_url, STORAGE.VISIBILITY.PRIVATE);

  providerLogger.info({ providerId: viewer.u_id, docId }, 'Verification document deleted');
};

// Status transitions
export const changeDocStatus = async (viewer, providerId, { status }) => {
  const provider = await providerRepo.findProfileById(providerId);
  if (!provider) throw new NotFoundError('Provider');

  const from = provider.doc_status;
  assertTransition('providerDocs', from, status, ACTORS.ADMIN);

  const isApproved = status === ProviderDocStatus.APPROVED;

  const updated = await runInTransaction(async (tx) => {
    const count = await providerRepo.updateDocStatus(
      providerId,
      {
        from,
        doc_status: status,
        verified_by_admin_id: isApproved ? viewer.u_id : null,
        verified_at: isApproved ? new Date() : null,
      },
      tx
    );

    if (count === 0) {
      providerLogger.warn(
        { adminId: viewer.u_id, providerId, from, to: status },
        'Concurrent provider document status change detected'
      );
      throw new AppError('Document status was changed by someone else, reload and try again', 409);
    }

    await notify(
      {
        recipientId: providerId,
        type: NotificationType.DOC_STATUS,
        message: `Your verification documents have been ${status.toLowerCase()}`,
        link: '/settings',
      },
      tx
    );

    return providerRepo.findProfileById(providerId, tx);
  });

  providerLogger.info(
    { adminId: viewer.u_id, providerId, from, to: status },
    'Provider document status changed'
  );
  return formatProvider(updated, { includeContact: true });
};
