import { VERSION } from '../shared/paths.js';
import { maySee } from '../shared/permissions.js';

const OLD_REPORT_MS = 10_000;
const OLD_STORAGE_MS = 45_000;                                   // checking many files at once can take a while

/** What the recorder said last. When it is silent, nobody knows how the cameras are doing. */
function recording(report, user, now, diagnostics) {
  if (!report) return { current: false, problems: [], cameras: [] };
  const current = now - report.at < OLD_REPORT_MS;
  return {
    current,
    problems: current ? report.problems : [],
    cameras: report.cameras.filter((c) => maySee(user.groups, c.groups)).map((c) => ({
      id: c.id, name: c.name, restarts: c.restarts, pid: diagnostics && current ? c.pid : null,
      state: current ? c.state : 'unknown',
      ...Object.fromEntries(['cause', 'fps', 'mbps', 'lastDataMs', 'writingSinceMs', 'nextTryMs'].map((k) => [k, current ? c[k] : null])),
    })),
  };
}

function storage({ indexing, storage: mover }, now) {
  const fresh = (r) => r !== undefined && now - r.at < OLD_STORAGE_MS;
  const locations = mover?.locations ?? [];
  return {
    current: fresh(indexing) && fresh(mover),
    problems: [...new Set([...(fresh(indexing) ? indexing.problems : []), ...(fresh(mover) ? mover.problems : [])])],
    waiting: fresh(indexing) ? indexing.waiting : null,
    quarantine: fresh(indexing) ? indexing.quarantine : null,
    locations: fresh(mover) ? locations : locations.map(({ id, name }) => ({ id, name, state: 'unknown', total: null, free: null, perDay: null, daysLeft: null, cleanup: null, missing: 0, unknown: 0, warnings: [], deletion: null, toCheck: null })),
  };
}

/** The state of the system, with only what this user may see. */
export function statusFor(user, { parts, reports }, now = Date.now()) {
  const may = (p) => user.permissions.includes(p);
  return {
    version: VERSION,
    parts: parts.map(({ nextTryAt, ...p }) => ({ ...p, pid: may('system.diagnostics') ? p.pid : null, nextTryInMs: nextTryAt === null ? null : Math.max(0, nextTryAt - now) })),
    recording: recording(reports.cameras, user, now, may('system.diagnostics')),
    storage: may('storage.view') ? storage(reports, now) : null,
  };
}
