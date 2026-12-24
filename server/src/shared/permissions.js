/** Everything a role can allow. Screens and addresses that don't exist yet are listed too, so roles need no change later. */
export const PERMISSIONS = [
  'live.view', 'playback.view', 'playback.export', 'recordings.delete',
  'sources.view', 'sources.manage', 'sources.restart',
  'storage.view', 'storage.manage',
  'health.view', 'alerts.view', 'alerts.manage',
  'system.diagnostics', 'system.restart', 'config.view', 'config.manage',
  'users.view', 'users.manage', 'roles.manage', 'audit.view',
];

export const ADMINISTRATOR = 'administrator';

/**
 * Permissions that came with a later version, and the one that included them before. A role that has the second gets
 * the first once. After that, taking it away counts.
 */
export const LATER = { 'live.view': 'playback.view' };

/** `groups`: null means all cameras. The administrator role is never changed. */
export const FIRST_ROLES = [
  { _id: ADMINISTRATOR, name: 'Administrator', permissions: PERMISSIONS, groups: null },
  { _id: 'superuser', name: 'Superuser', groups: null, permissions: ['live.view', 'playback.view', 'sources.view', 'sources.manage', 'sources.restart', 'storage.view', 'storage.manage', 'health.view', 'alerts.view', 'alerts.manage', 'system.diagnostics', 'users.view', 'users.manage'] },
  { _id: 'user', name: 'User', groups: null, permissions: ['live.view', 'playback.view', 'health.view'] },
];

/** May someone with these camera groups see this camera? */
export const maySee = (groups, cameraGroups) => groups === null || (cameraGroups ?? []).some((g) => groups.includes(g));
