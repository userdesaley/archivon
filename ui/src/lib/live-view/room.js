import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue';
import { Player } from '../player.js';
import { session } from '../store.js';
import { LiveConnection } from './connection.js';
import { LivePlayer } from './player.js';

const LOOK_MS = 250;
const FIRST = 4;                                                  // pictures that are opened at once, and how many more each time
const MORE = 3;
const STILL_MS = 4_000;
const STILL_PIECES_MS = 25_000;
const LATE_MS = 5_000;
const HIDDEN_MS = 30_000;
const PATIENCE_MS = 6_000;

/**
 * Opens exactly the cameras in `wanted` (a list of ids, the most important first) and closes all others.
 * How many this computer can show is found out while they are being opened, and never kept as a number.
 */
export function liveRoom(wanted) {
  const cameras = shallowRef(null);                               // null until the server told
  /** id -> {state, late, at, sound}. state: opening, live, still, full (the server), tired (this computer), codec */
  const shown = reactive({});
  const lost = ref(false);
  const until = ref(null);
  /** How many pictures run smoothly here, once that was found out. */
  const enough = ref(null);

  const players = new Map();                                      // id -> LivePlayer, one for each <video> in the page
  const turns = new Map();                                        // id -> number of the opening. Only what is in here is open
  const streams = new Map();                                      // number of the stream -> id
  const foreign = new Set();                                      // cameras whose format this browser can't play
  let turn = 0;
  let count = FIRST;
  let away = false;
  let awayTimer = null;
  let judged = { at: 0, dropped: 0, total: 0, bad: 0 };
  let openedAt = 0;
  let lookedAt = performance.now();
  let lateness = 0;

  const known = computed(() => new Map((cameras.value ?? []).map((c) => [c.id, c])));
  const line = computed(() => wanted.value.filter((id) => known.value.has(id)));

  const connection = new LiveConnection({
    news(n) {
      if (n.type === 'hello') { lost.value = false; until.value = n.until; } else if (n.type === 'cameras') { cameras.value = n.cameras; arrange(); } else if (n.type === 'beat') { for (const [stream, zero] of Object.entries(n.zeros)) players.get(streams.get(Number(stream)))?.zeroIs(zero); } else if (n.type === 'full' && turns.get(n.id) === n.turn) { players.get(n.id)?.stop(); shown[n.id] = { state: 'full' }; } else if (n.type === 'open' && turns.get(n.id) === n.turn) begin(n);
    },
    video(stream, time, bytes) { const p = players.get(streams.get(stream)); if (p?.on) p.take(time, bytes); },
    lost() { lost.value = true; },
    signedOut() { session.user = null; },
  });

  function begin(n) {
    for (const [stream, id] of streams) if (id === n.id) streams.delete(stream);
    if (!Player.plays(n.codec)) { foreign.add(n.id); shown[n.id] = { state: 'codec' }; arrange(); return; }
    const player = players.get(n.id);
    if (!player) return;
    streams.set(n.stream, n.id);
    openedAt = performance.now();
    player.start(n, { pieces: known.value.get(n.id)?.pieces === true, now: connection.now() });
    // A picture that stopped stays dark until the new one is there.
    shown[n.id] = { state: 'opening', since: connection.now(), sound: n.sound };
  }

  /** Closes what is not wanted any more, and asks for what is. */
  function arrange() {
    const able = away || cameras.value === null ? [] : line.value.filter((id) => players.has(id) && !foreign.has(id));
    const open = able.slice(0, count);
    for (const id of [...turns.keys()]) {
      if (open.includes(id)) continue;
      turns.delete(id);
      players.get(id)?.stop();
      for (const [stream, x] of streams) if (x === id) streams.delete(stream);
      delete shown[id];
    }
    for (const id of open) if (!turns.has(id)) { turns.set(id, turn += 1); shown[id] = { state: 'opening', since: connection.now() }; }
    for (const id of line.value) if (!turns.has(id)) shown[id] = { state: foreign.has(id) ? 'codec' : enough.value !== null && !away ? 'tired' : 'opening', since: connection.now() };
    connection.wish(open.map((id) => ({ id, turn: turns.get(id) })));
  }

  function look() {
    const now = connection.now();
    const started = performance.now();
    lateness = lateness * 0.8 + Math.max(0, started - lookedAt - LOOK_MS) * 0.2;
    lookedAt = started;
    if (document.hidden) return;
    for (const id of turns.keys()) {
      const player = players.get(id);
      const s = shown[id];
      if (!player?.on || !s || s.state === 'full') continue;
      const { shown: seen, stoppedMs, late, at } = player.look(now);
      const still = stoppedMs > (known.value.get(id)?.pieces ? STILL_PIECES_MS : STILL_MS);
      if (still && s.state !== 'opening') { if (s.state !== 'still') Object.assign(s, { state: 'still', late: null }); } else if (seen && !still) Object.assign(s, { state: 'live', at: at === null ? null : Math.round(at / 1_000) * 1_000, late: slow(s, late, now, known.value.get(id)?.pieces) });
    }
    judge(started);
  }

  /** null when the picture is near the present, 'unknown', or how many seconds it is behind. */
  function slow(s, late, now, pieces) {
    if (late === null) return pieces ? 'unknown' : null;
    if (late < (s.late ? LATE_MS - 1_000 : LATE_MS)) { s.slowSince = null; return null; }
    s.slowSince ??= now;
    if (now - s.slowSince < 1_000) return s.late ?? null;
    // The number changes only when it is clearly another one.
    const seconds = Math.max(5, Math.round(late / 5_000) * 5);
    return typeof s.late === 'number' && Math.abs(late / 1_000 - s.late) < 4 ? s.late : seconds;
  }

  /** Once a second: does everything run smoothly? Then a few more are opened. If not, the least important one is closed. */
  function judge(now) {
    if (now - judged.at < 1_000) return;
    let dropped = 0;
    let total = 0;
    for (const [id, p] of players) { if (!p.on) continue; const q = videos.get(id).getVideoPlaybackQuality(); dropped += q.droppedVideoFrames; total += q.totalVideoFrames; }
    const [lostNow, allNow] = [Math.max(0, dropped - judged.dropped), Math.max(0, total - judged.total)];
    const settled = now - openedAt > 1_500;
    const rough = settled && ((allNow > 10 && lostNow / allNow > 0.25) || lateness > 300);
    judged = { at: now, dropped, total, bad: rough ? judged.bad + 1 : 0 };
    const running = [...turns.keys()].filter((id) => players.get(id)?.on).length;
    if (judged.bad >= 4 && running > 1) {
      count = Math.max(1, Math.min(count, running) - Math.ceil(running / 8));
      enough.value = count;
      judged.bad = 0;
      openedAt = now;
      arrange();
      return;
    }
    const coming = [...turns.keys()].some((id) => shown[id]?.state === 'opening' && known.value.get(id)?.state !== 'offline' && connection.now() - shown[id].since < PATIENCE_MS);
    if (enough.value === null && settled && !rough && !coming && count < line.value.length) { count += MORE; arrange(); }
  }

  /** The user asks for it, or there is another number of boxes: then it is found out anew. */
  function again() { enough.value = null; foreign.clear(); count = Math.max(FIRST, Math.min(count, line.value.length)); judged.bad = 0; arrange(); }

  const videos = new Map();
  /** A box has its <video> now. */
  function attach(id, video) {
    videos.set(id, video);
    players.set(id, new LivePlayer(video, () => { players.get(id)?.stop(); turns.delete(id); setTimeout(arrange, 1_000); }));
    arrange();
  }
  function detach(id) { players.get(id)?.stop(); players.delete(id); videos.delete(id); arrange(); }

  function visible() {
    clearTimeout(awayTimer);
    if (document.hidden) { awayTimer = setTimeout(() => { away = true; arrange(); }, HIDDEN_MS); return; }
    lookedAt = performance.now();
    lateness = 0;
    openedAt = lookedAt;
    for (const p of players.values()) p.rested(connection.now());
    if (away) { away = false; arrange(); }
  }

  watch(line, (ids, before) => { if (ids.join() === before.join()) return; if (ids.length !== before.length) again(); else arrange(); }, { flush: 'post' });
  document.addEventListener('visibilitychange', visible);
  const timer = setInterval(look, LOOK_MS);
  onBeforeUnmount(() => {
    clearInterval(timer);
    clearTimeout(awayTimer);
    document.removeEventListener('visibilitychange', visible);
    connection.close();
    for (const p of players.values()) p.stop();
    players.clear();
    turns.clear();
  });
  return { cameras, known, shown, lost, until, enough, again, attach, detach };
}
