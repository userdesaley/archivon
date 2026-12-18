/** Lets only a few cameras start at the same moment. Starting many at once slows the whole computer down. */
export class Gate {
  #free; #holdMs; #queue = [];

  constructor(places, holdMs) { this.#free = places; this.#holdMs = holdMs; }

  /** Resolves to a function that gives the place back. That also happens by itself after a while. */
  async enter() {
    if (this.#free > 0) this.#free -= 1;
    else await new Promise((resolve) => { this.#queue.push(resolve); });
    let timer = null;
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      clearTimeout(timer);
      const next = this.#queue.shift();
      if (next) next(); else this.#free += 1;
    };
    timer = setTimeout(leave, this.#holdMs);
    return leave;
  }
}
