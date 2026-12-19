// Every camera causes these until its first keyframe arrives. They say nothing about a problem.
const JOINING = /non-existing [PS]PS|no frame!|decode_slice_header error|Last message repeated/;

/**
 * Writes FFmpeg's messages to a log. A message that repeats is written once and then counted,
 * because a bad stream can produce thousands of equal lines.
 */
export class LineLog {
  #log; #seen = new Map(); #timer; #rest = ''; #tail = [];
  /** True until the first picture of a run was recorded. */
  joining = false;
  /** Passwords in all their forms. They are replaced before a message goes anywhere. */
  hide = [];

  constructor(log, everyMs = 60_000) {
    this.#log = log;
    this.#timer = setInterval(() => this.#summary(), everyMs);
    this.#timer.unref();
  }

  write(chunk) {
    const lines = (this.#rest + chunk).split(/\r?\n|\r/);
    this.#rest = lines.pop().slice(-4000);
    for (const line of lines) this.#line(line);
  }

  #line(raw) {
    let text = raw.replace(/ @ [0-9a-f]{8,}\]/g, ']').trim();   // the number changes at every start and means nothing
    for (const word of this.hide) text = text.replaceAll(word, '***');
    if (!text || (this.joining && JOINING.test(text))) return;
    this.#tail.push(text);
    if (this.#tail.length > 40) this.#tail.shift();
    const key = text.replace(/\d+/g, '#');
    if (this.#seen.has(key)) { this.#seen.set(key, this.#seen.get(key) + 1); return; }
    if (this.#seen.size < 200) this.#seen.set(key, 0);
    this.#log[/\[(error|fatal|panic)\]/.test(text) ? 'error' : 'warn'](text);
  }

  /** The last messages, to find out why FFmpeg ended. */
  tail() { return [...this.#tail, this.#rest].join('\n'); }

  forget() { this.#tail = []; this.joining = true; }

  #summary() {
    for (const [text, times] of this.#seen) if (times) this.#log.warn({ times }, `repeated: ${text}`);
    this.#seen.clear();
  }

  close() { clearInterval(this.#timer); if (this.#rest) this.#line(this.#rest); this.#rest = ''; this.#summary(); }
}
