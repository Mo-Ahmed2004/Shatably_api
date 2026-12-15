import { ACTORS, ROLES } from '../utils/constants.js';
import { AppError } from '../utils/customError.js';

const FORBIDDEN_MESSAGE = 'You do not have permission to perform this action';

// Relationship (there is intentionally no admin branch: admins cannot access chats)
export const relationToChat = (viewer, chat) => {
  if (!viewer || !chat) return ACTORS.NONE;
  if (viewer.role !== ROLES.CLIENT && viewer.role !== ROLES.PROVIDER) return ACTORS.NONE;
  if (viewer.u_id === chat.client_id || viewer.u_id === chat.provider_id) {
    return ACTORS.PARTICIPANT;
  }
  return ACTORS.NONE;
};

// Visibility & list scope
export const canViewChat = (viewer, chat) =>
  relationToChat(viewer, chat) === ACTORS.PARTICIPANT;

export const chatScopeFor = (viewer) => {
  if (viewer?.role === ROLES.CLIENT) return { userId: viewer.u_id, role: ROLES.CLIENT };
  if (viewer?.role === ROLES.PROVIDER) return { userId: viewer.u_id, role: ROLES.PROVIDER };
  throw new AppError(FORBIDDEN_MESSAGE, 403);
};

// Initiation rule (single source of truth for chats, provider profiles, and contracts)
export const canStartChat = (viewer, target, ctx = {}) => {
  if (!viewer || !target) return false;
  if (viewer.u_id && target.u_id && viewer.u_id === target.u_id) return false;

  if (viewer.role === ROLES.CLIENT && target.role === ROLES.PROVIDER) {
    return Boolean(ctx.providerVerified);
  }
  if (viewer.role === ROLES.PROVIDER && target.role === ROLES.CLIENT) {
    return Boolean(ctx.hasApplicationOrInvitation);
  }
  return false;
};

// Counterpart resolution
export const counterpartOf = (viewer, chat) => {
  if (!viewer || !chat) return null;
  if (viewer.u_id === chat.client_id) {
    return {
      u_id: chat.provider_id ?? null,
      user: chat.provider?.user ?? null,
      role: ROLES.PROVIDER,
    };
  }
  if (viewer.u_id === chat.provider_id) {
    return {
      u_id: chat.client_id ?? null,
      user: chat.client?.user ?? null,
      role: ROLES.CLIENT,
    };
  }
  return null;
};
