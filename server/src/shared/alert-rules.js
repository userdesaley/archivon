// What Archivon watches. The screens use this list too.

/**
 * `value`: after how many minutes an alert starts, or another number where `unit` says so. 0: at once.
 * `area`: whom it concerns. 'camera': who may see the camera, 'storage': storage.view, 'system': everybody who sees alerts.
 */
export const RULES = {
  'camera-offline': { value: 2, unit: 'minutes', level: 'urgent', area: 'camera' },
  'camera-refused': { value: 1, unit: 'minutes', level: 'urgent', area: 'camera' },
  'camera-unstable': { value: 10, unit: 'minutes', level: 'warning', area: 'camera' },
  'camera-missing': { value: 5, unit: 'missing', level: 'warning', area: 'camera' },
  'recording-paused': { value: 0, unit: 'minutes', level: 'urgent', area: 'system' },
  'recorder-broken': { value: 0, unit: 'minutes', level: 'urgent', area: 'system' },
  'folder-unavailable': { value: 5, unit: 'minutes', level: 'urgent', area: 'storage' },
  'folder-space': { value: 60, unit: 'minutes', level: 'warning', area: 'storage' },
  'deletion-stopped': { value: 0, unit: 'minutes', level: 'urgent', area: 'storage' },
  'files-waiting': { value: 60, unit: 'minutes', level: 'warning', area: 'storage' },
  'many-missing': { value: 0, unit: 'minutes', level: 'warning', area: 'storage' },
  'damaged-files': { value: 5, unit: 'files', level: 'warning', area: 'storage' },
  database: { value: 2, unit: 'minutes', level: 'urgent', area: 'system' },
  'part-failing': { value: 3, unit: 'times', level: 'urgent', area: 'system' },
  certificate: { value: 30, unit: 'days', level: 'urgent', area: 'system' },
  backup: { value: 36, unit: 'hours', level: 'warning', area: 'system' },
  'list-mistake': { value: 5, unit: 'minutes', level: 'warning', area: 'system' },
};
export const LIMITS = { minutes: [0, 1440], missing: [1, 59], files: [1, 1000], times: [1, 100], days: [1, 365], hours: [1, 720] };

/** Rules that somebody changed: {rule: number, or false for "off"}. Returns {rules} or {issues: [{field, code}]}. */
export function parseRules(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { issues: [{ field: '', code: 'invalid' }] };
  const wrong = Object.entries(value).filter(([id, v]) => {
    if (!Object.hasOwn(RULES, id)) return true;
    const [min, max] = LIMITS[RULES[id].unit];
    return v !== false && !(typeof v === 'number' && v >= min && v <= max);
  });
  return wrong.length ? { issues: wrong.map(([field]) => ({ field, code: 'invalid' })) } : { rules: { ...value } };
}
export const rulesWith = (changed) => Object.fromEntries(Object.entries(RULES).map(([id, r]) => [id, changed[id] ?? r.value]));
