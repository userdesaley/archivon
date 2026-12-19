import { randomUUID } from 'node:crypto';
import { openLog, setLogLevel } from './logger.js';
import { LiveSettings } from './settings.js';

/** Why a part can't do what it was asked. `code` reaches the user: 'no-answer', 'busy', 'not-found' and others. */
export class AskError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/**
 * Runs one part of Archivon as a child of the supervisor.
 *
 * Messages from the supervisor: {type:'init', config, heartbeatMs}, {type:'shutdown'}, {type:'status', status}
 * Messages to the supervisor:   {type:'ready'}, {type:'alive'}
 * Both ways:                    {type:'event', to, name, data}, which the supervisor passes on to the worker `to`
 *
 * `start` gets {config, log, tell, ask}; `tell(to, name, data)` sends an event. An event is lost when the other
 * worker is down, so it must never be the only record of something.
 * `ask(to, name, data, limitMs)` waits for the answer of another worker, or of the supervisor. `onAsk(name, data)` gives one.
 * `onInterrupt` runs at Ctrl+C, before the supervisor says anything, because child programs get that key too.
 *
 * `config` changes by itself when an administrator changes a setting. `onSettings` runs then.
 *
 * @param {{name: string, start?: Function, stop?: Function, onStatus?: Function, onEvent?: Function, onAsk?: Function, onInterrupt?: Function, onSettings?: Function}} part
 */
export function runWorker({ name, start, stop, onStatus, onEvent, onAsk, onInterrupt, onSettings }) {
  if (!process.send) {
    console.error(`The ${name} is started by the supervisor. Run "npm run dev" instead.`);
    process.exit(1);
  }
  // Ctrl+C reaches every process in the console. The supervisor alone decides the order of stopping.
  for (const signal of ['SIGINT', 'SIGBREAK', 'SIGHUP']) process.on(signal, () => onInterrupt?.());

  let log;
  let close = () => {};
  let heartbeat;
  let stopping = false;

  // The supervisor may disappear at any moment, and then a message can't be delivered.
  const send = (msg) => { if (process.connected) process.send(msg, () => {}); };
  const tell = (to, event, data) => send({ type: 'event', to, name: event, data });

  const open = new Map();                                        // questions without an answer yet
  const ask = (to, question, data = {}, limitMs = 10_000) => new Promise((resolve, reject) => {
    const id = randomUUID();
    const timer = setTimeout(() => { open.delete(id); reject(new AskError('no-answer')); }, limitMs);
    open.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    tell(to, 'ask', { id, from: name, name: question, data });
  });
  async function answer({ id, from, name: question, data }) {
    try {
      if (!onAsk) throw new AskError('not-found');
      tell(from, 'answer', { id, value: await onAsk(question, data) ?? {} });
    } catch (e) {
      if (!(e instanceof AskError)) log.error(e, 'a question could not be answered');
      tell(from, 'answer', { id, code: e instanceof AskError ? e.code : 'failed' });
    }
  }
  function answered({ id, value, code }) {
    const question = open.get(id);
    open.delete(id);
    if (code) question?.reject(new AskError(code)); else question?.resolve(value);
  }

  async function finish(why) {
    if (stopping) return;
    stopping = true;
    clearInterval(heartbeat);
    log?.info(why);
    let code = 0;
    try {
      await stop?.();
    } catch (e) {
      log?.error(e, 'stopping failed');
      code = 1;
    }
    close();
    process.exit(code);
  }

  function crash(e) {
    log?.fatal(e, 'unexpected error');
    if (!log) console.error(e);
    close();
    process.exit(1);
  }
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);

  // Without the supervisor nobody would ever stop this process.
  process.on('disconnect', () => finish('the supervisor is gone, stopping'));

  process.on('message', async (msg) => {
    if (msg.type === 'init') {
      ({ log, close } = await openLog(msg.config, name));
      const settings = new LiveSettings({ config: msg.config, log, onChange: (c) => { setLogLevel(c.logs.level); onSettings?.(c); } });
      await settings.start();
      await start?.({ config: msg.config, log, tell, ask });
      if (stopping) return;
      heartbeat = setInterval(() => send({ type: 'alive' }), msg.heartbeatMs);
      log.info('started');
      send({ type: 'ready' });
    } else if (msg.type === 'shutdown') {
      finish('stopping');
    } else if (msg.type === 'status') {
      onStatus?.(msg.status);
    } else if (msg.type === 'event') {
      if (msg.name === 'ask') answer(msg.data);
      else if (msg.name === 'answer') answered(msg.data);
      else onEvent?.(msg.name, msg.data);
    }
  });
}
