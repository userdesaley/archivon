import { statusFor } from './status.js';

const EVERY_MS = 2_000;

/** Sends the status to a browser whenever it changed, over one connection that stays open (Server-Sent Events). */
export function liveStatus({ accounts, getState, token, log }) {
  return async (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    let last = '';
    let quiet = 0;
    let timer = null;
    const send = async () => {
      try {
        // Signing out or losing a permission ends the connection too.
        const user = await accounts.session(token(req));
        if (!user?.permissions.includes('health.view')) { res.write('event: signed-out\ndata: {}\n\n'); res.end(); return; }
        const text = JSON.stringify(statusFor(user, getState()));
        quiet += 1;
        if (text !== last || quiet > 10) { res.write(`data: ${text}\n\n`); last = text; quiet = 0; }
      } catch (e) {
        log.error(e, 'the live status ended');
        res.end();
        return;
      }
      if (!res.closed) timer = setTimeout(send, EVERY_MS);
    };
    res.on('close', () => clearTimeout(timer));
    await send();
  };
}
