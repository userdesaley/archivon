import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { session } from './store.js';

/** The state of the system while the page is open. {status, lost} */
export function liveStatus() {
  const status = shallowRef(null);
  const lost = ref(false);
  let source;
  let silence;
  const alive = () => { clearTimeout(silence); silence = setTimeout(() => { lost.value = true; }, 30_000); };
  onMounted(() => {
    source = new EventSource('api/status/live');
    source.onmessage = (e) => { status.value = JSON.parse(e.data); lost.value = false; alive(); };
    source.onerror = () => { lost.value = true; };               // the browser tries again by itself
    source.addEventListener('signed-out', () => { source.close(); session.user = null; });
    alive();
  });
  onBeforeUnmount(() => { source?.close(); clearTimeout(silence); });
  return { status, lost };
}
