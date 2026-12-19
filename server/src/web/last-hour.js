const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOT_YET = 2 * MINUTE;                                       // a file is entered only after it is finished
const LONGEST_FILE = 10 * MINUTE;

/** How much of the last hour was recorded. It is the same for all users, so it is calculated once for all of them. */
export class LastHour {
  #db; #documents; #last = null;

  constructor({ db, documents }) { this.#db = db; this.#documents = documents; }

  /** {from, to, cameras: [{id, groups, files, minutes, expected}]}. expected is null for a camera that never recorded. */
  get() {
    const now = Date.now();
    if (this.#last && now - this.#last.at < 20_000) return this.#last.value;
    const value = this.#calculate(now);
    this.#last = { at: now, value };
    value.catch(() => { if (this.#last?.value === value) this.#last = null; });
    return value;
  }

  async #calculate(now) {
    const [from, to] = [now - NOT_YET - HOUR, now - NOT_YET];
    const { recordings } = this.#db;
    const cameras = (await this.#documents.read('cameras')).value.filter((x) => x.enabled);
    const list = await recordings.aggregate([
      { $match: { sourceId: { $in: cameras.map((x) => x.id) }, startUtc: { $gt: new Date(from - LONGEST_FILE), $lt: new Date(to) }, endUtc: { $gt: new Date(from) }, state: { $in: ['indexed', 'stored'] } } },
      { $group: { _id: '$sourceId', ms: { $sum: { $subtract: [{ $min: ['$endUtc', new Date(to)] }, { $max: ['$startUtc', new Date(from)] }] } }, files: { $sum: 1 } } },
    ]).toArray();
    const recorded = new Map(list.map((x) => [x._id, { ms: Math.max(0, x.ms), files: x.files }]));
    return { from, to, cameras: await Promise.all(cameras.map(async (x) => {
      const { ms = 0, files = 0 } = recorded.get(x.id) ?? {};
      let expected = HOUR;
      if (ms < 0.98 * HOUR) {
        // A camera that began during this hour can't have recorded all of it.
        const first = await recordings.findOne({ sourceId: x.id }, { sort: { startUtc: 1 }, projection: { startUtc: 1 } });
        expected = first ? Math.max(0, Math.min(HOUR, to - first.startUtc.getTime())) : null;
      }
      return { id: x.id, groups: x.groups, files, minutes: ms / MINUTE, expected: expected === null ? null : expected / MINUTE };
    })) };
  }
}
