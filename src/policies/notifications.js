// Scope (no admin branch: notifications are personal for everyone, admins included)
export const notificationScopeFor = (viewer) => ({
  recipient_id: viewer.u_id,
});
