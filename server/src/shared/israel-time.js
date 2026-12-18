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
