/** Everything a role can allow. Screens and addresses that don't exist yet are listed too, so roles need no change later. */
export const PERMISSIONS = [
  'playback.view', 'playback.export', 'recordings.delete',
  'sources.view', 'sources.manage', 'sources.restart',
  'storage.view', 'storage.manage',
  'health.view', 'alerts.view', 'alerts.manage',
  'system.diagnostics', 'system.restart', 'config.view', 'config.manage',
  'users.view', 'users.manage', 'roles.manage', 'audit.view',
];

export const ADMINISTRATOR = 'administrator';

/** `groups`: null means all cameras. The administrator role is never changed. */
export const FIRST_ROLES = [
  { _id: ADMINISTRATOR, name: 'Administrator', permissions: PERMISSIONS, groups: null },
  { _id: 'superuser', name: 'Superuser', groups: null, permissions: ['playback.view', 'sources.view', 'sources.manage', 'sources.restart', 'storage.view', 'storage.manage', 'health.view', 'alerts.view', 'alerts.manage', 'system.diagnostics', 'users.view', 'users.manage'] },
  { _id: 'user', name: 'User', groups: null, permissions: ['playback.view', 'health.view'] },
];

/** May someone with these camera groups see this camera? */
export const maySee = (groups, cameraGroups) => groups === null || (cameraGroups ?? []).some((g) => groups.includes(g));
