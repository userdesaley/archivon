export const PACKET = 188;
const TURN = 20 * 3600 * 90_000;                                  // the clock of MPEG-TS overflows after 26 hours
const CODECS = { 0x1b: 'h264', 0x24: 'hevc' };

const pidOf = (b, o) => ((b[o + 1] & 0x1f) << 8) | b[o + 2];
const payloadAt = (b, o) => o + (b[o + 3] & 0x20 ? 5 + b[o + 4] : 4);
const readTime = (b, a) => ((b[a] >> 1) & 7) * 2 ** 30 + (b[a + 1] << 22) + ((b[a + 2] >> 1) << 15) + (b[a + 3] << 7) + (b[a + 4] >> 1);
function writeTime(b, a, t) {
  b[a] = (b[a] & 0xf1) | ((Math.floor(t / 2 ** 30) & 7) << 1);
  b[a + 1] = (t >> 22) & 0xff; b[a + 2] = ((t >> 14) & 0xfe) | 1; b[a + 3] = (t >> 7) & 0xff; b[a + 4] = ((t << 1) & 0xfe) | 1;
}
/** Does a picture or a piece of sound begin in this packet? Then where its header is, or 0. */
function headerAt(b, o) {
  if (!(b[o + 1] & 0x40) || !(b[o + 3] & 0x10)) return 0;
  const a = payloadAt(b, o);
  return a <= o + PACKET - 19 && b[a] === 0 && b[a + 1] === 0 && b[a + 2] === 1 && b[a + 7] & 0x80 ? a : 0;
}
const isKey = (b, o) => (b[o + 3] & 0x20) !== 0 && b[o + 4] > 0 && (b[o + 5] & 0x40) !== 0;

/** What is in a stream: {pmt, video, sound, codec, tables}, from the packets at the start of a file. null when it is not there yet. */
export function readTables(b) {
  let pat = null;
  for (let o = 0; o + PACKET <= b.length; o += PACKET) {
    if (b[o] !== 0x47) return null;
    const a = payloadAt(b, o) + 1 + b[payloadAt(b, o)];
    if (pidOf(b, o) === 0) pat = { packet: Buffer.from(b.subarray(o, o + PACKET)), pmt: ((b[a + 10] & 0x1f) << 8) | b[a + 11] };
    else if (pat && pidOf(b, o) === pat.pmt) {
      const end = Math.min(o + PACKET, a + 3 + (((b[a + 1] & 0x0f) << 8) | b[a + 2]) - 4);
      const found = { pmt: pat.pmt, video: null, sound: null, codec: null };
      for (let i = a + 12 + (((b[a + 10] & 0x0f) << 8) | b[a + 11]); i + 5 <= end; i += 5 + (((b[i + 3] & 0x0f) << 8) | b[i + 4])) {
        const pid = ((b[i + 1] & 0x1f) << 8) | b[i + 2];
        if (CODECS[b[i]]) { found.video ??= pid; found.codec ??= CODECS[b[i]]; } else if (b[i] === 0x0f) found.sound ??= pid;
      }
      return found.video === null ? null : { ...found, tables: Buffer.concat([pat.packet, b.subarray(o, o + PACKET)]) };
    }
  }
  return null;
}

/** Where the last full picture begins in these whole packets, or -1. */
export function lastKey(b, video) {
  for (let o = b.length - PACKET; o >= 0; o -= PACKET) if (pidOf(b, o) === video && isKey(b, o) && headerAt(b, o)) return o;
  return -1;
}

/**
 * Makes one stream without a break out of the files of a camera. Each file begins its clock at zero; here it goes on.
 * Times are in the unit of MPEG-TS, 1/90000 second.
 */
export class Joiner {
  #offset = 0; #last = null; #step = 3_600; #fresh = false; #counters = new Map(); #tables;

  constructor(tables) { this.#tables = tables; }

  get last() { return this.#last; }
  /** After many hours the viewers must begin anew, before the clock overflows. Only possible where a file begins. */
  get full() { return this.#last !== null && this.#last > TURN; }

  /** What comes next is from another file. */
  nextFile() { this.#fresh = true; }

  /**
   * Changes whole packets in place, and says where pictures begin: [{at, key, time}]. Everything before the first one
   * belongs to the picture before.
   */
  push(b) {
    const starts = [];
    const { video, sound } = this.#tables;
    if (this.#fresh) {
      // Sound may come before the first picture, and needs the same new clock.
      for (let o = 0; o < b.length; o += PACKET) {
        const a = pidOf(b, o) === video ? headerAt(b, o) : 0;
        if (!a) continue;
        if (this.#last !== null) this.#offset = this.#last + this.#step - this.#decodeTime(b, a);
        this.#fresh = false;
        break;
      }
    }
    for (let o = 0; o < b.length; o += PACKET) {
      const pid = pidOf(b, o);
      if (pid === video || pid === sound) {
        const a = headerAt(b, o);
        if (a) {
          const both = (b[a + 7] & 0xc0) === 0xc0;
          const time = this.#decodeTime(b, a) + this.#offset;
          writeTime(b, a + 9, readTime(b, a + 9) + this.#offset);
          if (both) writeTime(b, a + 14, time);
          if (pid === video) {
            if (this.#last !== null && time > this.#last) this.#step = Math.min(18_000, time - this.#last);
            this.#last = time;
            starts.push({ at: o, key: isKey(b, o), time });
          }
        }
        if ((b[o + 3] & 0x20) && b[o + 4] > 6 && (b[o + 5] & 0x10)) this.#moveClock(b, o + 6);
      }
      if (b[o + 3] & 0x10) { const n = ((this.#counters.get(pid) ?? 15) + 1) & 15; this.#counters.set(pid, n); b[o + 3] = (b[o + 3] & 0xf0) | n; }
    }
    return starts;
  }

  #decodeTime(b, a) { return readTime(b, a + ((b[a + 7] & 0xc0) === 0xc0 ? 14 : 9)); }

  #moveClock(b, a) {
    const t = Math.max(0, b[a] * 2 ** 25 + (b[a + 1] << 17) + (b[a + 2] << 9) + (b[a + 3] << 1) + (b[a + 4] >> 7) + this.#offset);
    b[a] = Math.floor(t / 2 ** 25) & 0xff; b[a + 1] = (t >> 17) & 0xff; b[a + 2] = (t >> 9) & 0xff; b[a + 3] = (t >> 1) & 0xff; b[a + 4] = (b[a + 4] & 0x7f) | ((t & 1) << 7);
  }
}
