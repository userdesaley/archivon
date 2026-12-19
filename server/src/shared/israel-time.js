const PARTS = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jerusalem', hourCycle: 'h23', timeZoneName: 'longOffset',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

/** Israel time of a moment: {date: '2026-12-18', stamp: '20261218T213000+0200'}. The offset keeps the repeated hour in October apart. */
export function israelTime(ms) {
  const p = Object.fromEntries(PARTS.formatToParts(ms).map((x) => [x.type, x.value]));
  const offset = p.timeZoneName.replace('GMT', '').replace(':', '');
  return { date: `${p.year}-${p.month}-${p.day}`, stamp: `${p.year}${p.month}${p.day}T${p.hour}${p.minute}${p.second}${offset}` };
}

/**
 * The moments with this Israel time ('20261218', '213000'): one, two in the repeated hour in October, earlier one first,
 * or none for a time that does not exist.
 */
export function momentsOf(date, time) {
  const asUtc = Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4, 6)}Z`);
  if (Number.isNaN(asUtc)) return [];
  return [3, 2].map((hours) => asUtc - hours * 3_600_000).filter((ms) => israelTime(ms).stamp.startsWith(`${date}T${time}`));
}
