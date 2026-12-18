// Israel time. All moments inside the program are milliseconds in UTC; only the screen and the search form use local time.
const PARTS = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jerusalem', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
const OFFSETS = [180, 120];                                       // minutes ahead of UTC in summer and in winter

/** {date: '2026-12-18', time: '21:30:00'} */
export function israel(ms) {
  const p = Object.fromEntries(PARTS.formatToParts(ms).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}:${p.second}` };
}

/**
 * The moments with this date and time in Israel: one, two in the repeated hour in October (the first one first),
 * or none in the hour that is left out in March.
 */
export function momentsOf(date, time) {
  const full = time.length === 5 ? `${time}:00` : time;
  const asUtc = Date.parse(`${date}T${full}Z`);
  if (Number.isNaN(asUtc)) return [];
  return OFFSETS.map((m) => asUtc - m * 60_000).filter((ms) => { const l = israel(ms); return l.date === date && l.time === full; });
}

export const nextDate = (date, days = 1) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * The range of a search. `to` at or before `from` means the next day. `fromSecond` and `toSecond` choose the second
 * one in the repeated hour. Returns {from, to, fromTwice, toTwice}, or null when the form is not complete.
 */
export function rangeOf({ date, from, to, fromSecond = false, toSecond = false }) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !/^\d\d:\d\d/.test(from) || !/^\d\d:\d\d/.test(to)) return null;
  // In the hour that is left out in March, the clock jumps. The same number of minutes later is meant.
  const pick = (d, t, second) => {
    const list = momentsOf(d, t);
    if (list.length) return { ms: list[second && list.length > 1 ? 1 : 0], twice: list.length > 1 };
    return { ms: Date.parse(`${d}T${t.length === 5 ? `${t}:00` : t}Z`) - 120 * 60_000, twice: false };
  };
  const a = pick(date, from, fromSecond);
  let b = pick(date, to, toSecond);
  if (b.ms <= a.ms && b.twice && !toSecond && from < '03:00' && to > from) b = pick(date, to, true);
  if (b.ms <= a.ms) b = pick(nextDate(date), to, toSecond);
  return { from: a.ms, to: b.ms, fromTwice: a.twice, toTwice: b.twice };
}

export const clock = (ms, seconds = true) => israel(ms).time.slice(0, seconds ? 8 : 5);
export function dateText(ms, language) {
  const [y, m, d] = israel(ms).date.split('-');
  return language === 'he' ? `${d}.${m}.${y}` : `${d}/${m}/${y}`;
}
