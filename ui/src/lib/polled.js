import { onBeforeUnmount, ref, shallowRef } from 'vue';
import { get } from './api.js';
import { ended } from './store.js';

/** Asks an address again and again while the page is open. {data, lost, load} */
export function polled(url, everyMs = 4_000) {
  const data = shallowRef(null);
  const lost = ref(false);
  let timer;
  let open = true;
  let turn = 0;
  async function load() {
    clearTimeout(timer);
    const mine = turn += 1;
    try {
      const answer = await get(typeof url === 'function' ? url() : url);
      if (mine === turn) { data.value = answer; lost.value = false; }          // an older answer may come later
    } catch (e) {
      if (ended(e)) return;
      if (mine === turn) lost.value = true;
    }
    if (open && mine === turn) timer = setTimeout(load, everyMs);
  }
  onBeforeUnmount(() => { open = false; clearTimeout(timer); });
  return { data, lost, load };
}
