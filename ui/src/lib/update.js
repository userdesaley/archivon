import { watch } from 'vue';
import { linkTo, place } from './store.js';

const SCRIPT = /<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/;
const nameOf = (src) => src.split('/').at(-1);

/**
 * After an update of Archivon an open page would go on with the old program. The name of the program file changes with
 * every version, so the page compares its own with the one the server offers now, and loads itself again. It waits
 * for the next change of the screen when something could be lost: typed text, a recording being played, cameras being
 * arranged, or a full screen, which only a person can open again.
 */
export function followUpdates() {
  const own = nameOf(document.querySelector('script[type="module"]')?.src ?? '');
  if (!own) return;
  let newer = null;
  let typed = false;
  const free = () => !typed && place.page !== 'playback' && !document.fullscreenElement && !document.querySelector('dialog[open], .editing');
  // Once for each version: if something on the way still delivers the old page, it must not load for ever.
  const reload = () => { if (sessionStorage.getItem('updated-to') === newer) return; sessionStorage.setItem('updated-to', newer); location.reload(); };
  async function look() {
    try {
      const res = await fetch(linkTo(''), { cache: 'no-cache', signal: AbortSignal.timeout(20_000) });
      const offered = res.ok ? SCRIPT.exec(await res.text())?.[1] : null;
      if (offered) newer = nameOf(offered) === own ? null : nameOf(offered);
    } catch { /* the server is away, perhaps for this very update */ }
    if (newer && free()) reload();
  }
  setInterval(look, 60_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) look(); });
  document.addEventListener('input', () => { typed = true; });
  watch(() => place.page, () => { typed = false; if (newer) reload(); }, { flush: 'post' });
}
