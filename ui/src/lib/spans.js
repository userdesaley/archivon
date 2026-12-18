// What the timeline draws, and where one can jump to. Nothing here knows about the screen or the player.

const TOUCHING_MS = 1_500;                                        // smaller gaps between two files are not shown

/** Joins neighbouring files of the same kind into spans, cut to the range: [{kind, start, end}] */
export function spansOf(segments, from, to, writingSince = null, now = Date.now()) {
  const spans = [];
  const add = (kind, start, end) => {
    const s = Math.max(start, from);
    const e = Math.min(end, to);
    if (e <= s) return;
    const last = spans.at(-1);
    if (last && last.kind === kind && s - last.end <= TOUCHING_MS) last.end = Math.max(last.end, e);
    else spans.push({ kind, start: s, end: e });
  };
  for (const s of segments) add(s.kind, s.start, s.end);
  if (writingSince !== null) {
    const lastEnd = segments.reduce((a, s) => Math.max(a, s.end), 0);
    add('writing', Math.max(writingSince, lastEnd), now);
  }
  return spans;
}

/** The playable file at this moment, or the nearest one: {segment, at}. null when there is none. */
export function nearest(segments, ms) {
  let best = null;
  let distance = Infinity;
  for (const s of segments) {
    if (s.kind !== 'ok') continue;
    if (ms >= s.start && ms < s.end) return { segment: s, at: ms };
    const d = ms < s.start ? s.start - ms : ms - s.end;
    if (d <= distance) { distance = d; best = { segment: s, at: ms < s.start ? s.start : Math.max(s.start, s.end - 1_000) }; }
  }
  return best;
}

/** Where to go when jumping by some seconds: gaps don't count, so five seconds are always five seconds of video. */
export function jump(segments, ms, seconds) {
  const list = segments.filter((s) => s.kind === 'ok');
  let i = list.findIndex((s) => ms < s.end);
  if (i < 0) i = list.length - 1;
  if (i < 0) return ms;
  let at = Math.min(Math.max(ms, list[i].start), list[i].end) + seconds * 1000;
  while (at >= list[i].end && i < list.length - 1) { at = list[i + 1].start + (at - list[i].end); i += 1; }
  while (at < list[i].start && i > 0) { at = list[i - 1].end - (list[i].start - at); i -= 1; }
  return Math.min(Math.max(at, list[i].start), list[i].end - 200);
}

const STEPS = [10, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10_800, 21_600].map((s) => s * 1000);
/** Moments for the labels, on round times, at most one for every `pixels` pixels. */
export function ticks(from, to, width, pixels = 84) {
  const step = STEPS.find((s) => (width * s) / (to - from) >= pixels) ?? STEPS.at(-1);
  // Israel is whole hours from UTC, and 2 or 3 are no multiple of 6, so steps above an hour start at the range itself.
  const first = Math.ceil(from / Math.min(step, 3_600_000)) * Math.min(step, 3_600_000);
  const list = [];
  for (let t = first; t <= to; t += step) list.push(t);
  return list;
}
