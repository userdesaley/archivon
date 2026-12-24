import { randomUUID } from 'node:crypto';
import { maySee } from '../../shared/permissions.js';
import { SaveError } from '../documents.js';

/** How many boxes each kind has. The first box of "1+5" is the large one. */
export const KINDS = { 1: 1, 4: 4, 9: 9, 16: 16, '1+5': 6 };
const MOST_BOXES = 16;
const MOST = 50;

const wrong = (field, code) => new SaveError(400, 'mistakes', [{ field, code }]);

/** What each user arranged on the Live screen: layouts with a name, and what was there last. */
export class Layouts {
  #db; #cameras;

  /** `cameras()` gives all cameras: [{id, groups}]. */
  constructor({ db, cameras }) { this.#db = db; this.#cameras = cameras; }

  /** Checks what a browser sent. A camera that the user may not see becomes an empty box, and one camera is there only once. */
  async #clean(user, kind, boxes, most = MOST_BOXES) {
    if (!Object.hasOwn(KINDS, kind) || !Array.isArray(boxes) || boxes.length > MOST_BOXES || boxes.some((b) => b !== null && typeof b !== 'string')) throw new SaveError(400, 'bad-request');
    const known = new Set((await this.#cameras()).filter((c) => maySee(user.groups, c.groups)).map((c) => c.id));
    return boxes.slice(0, most).map((b, i) => (known.has(b) && boxes.indexOf(b) === i ? b : null));
  }

  async list(user) {
    const all = await this.#db.layouts.find({ user: user.id }).sort({ name: 1 }).limit(MOST + 1).toArray();
    const shown = async ({ _id, name, kind, boxes, layout }) => ({ id: _id, name, kind, boxes: await this.#clean(user, kind, boxes), ...(layout === undefined ? {} : { layout }) });
    const last = all.find((l) => l.name === null);
    return { layouts: await Promise.all(all.filter((l) => l.name !== null).map(shown)), last: last ? await shown(last) : null };
  }

  /** What is on the screen now. It opens again next time, on every computer. */
  async keep(user, { kind, boxes, layout }) {
    const clean = await this.#clean(user, kind, boxes);
    await this.#db.layouts.updateOne({ _id: `last ${user.id}` }, { $set: { user: user.id, name: null, kind, boxes: clean, layout: typeof layout === 'string' ? layout : null, changedAt: new Date() } }, { upsert: true });
  }

  /** Saves under a name. Without `id` it is a new one. */
  async save(user, { id, name, kind, boxes }) {
    const clean = await this.#clean(user, kind, boxes, KINDS[kind]);
    const text = typeof name === 'string' ? name.trim() : '';
    if (!text || text.length > 60 || /[\u0000-\u001f]/.test(text)) throw wrong('name', text ? 'invalid' : 'missing');
    const own = await this.#db.layouts.find({ user: user.id, name: { $ne: null } }).project({ name: 1 }).toArray();
    if (own.some((l) => l.name === text && l._id !== id)) throw wrong('name', 'taken');
    if (id === undefined) {
      if (own.length >= MOST) throw wrong('name', 'many');
      const _id = randomUUID();
      await this.#db.layouts.insertOne({ _id, user: user.id, name: text, kind, boxes: clean, changedAt: new Date() });
      return { id: _id };
    }
    if (!own.some((l) => l._id === id)) throw new SaveError(404, 'not-found');
    await this.#db.layouts.updateOne({ _id: id, user: user.id }, { $set: { name: text, kind, boxes: clean, changedAt: new Date() } });
    return { id };
  }

  async remove(user, id) {
    const { deletedCount } = await this.#db.layouts.deleteOne({ _id: String(id), user: user.id, name: { $ne: null } });
    if (!deletedCount) throw new SaveError(404, 'not-found');
  }
}
