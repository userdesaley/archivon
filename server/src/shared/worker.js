import { openLog } from './logger.js';

/**
 * Runs one part of Archivon as a child of the supervisor.
 *
 * Messages from the supervisor: {type:'init', config, heartbeatMs}, {type:'shutdown'}, {type:'status', status}
 * Messages to the supervisor:   {type:'ready'}, {type:'alive'}
 *
 * @param {{name: string, start?: Function, stop?: Function, onStatus?: Function}} part
 */
export function runWorker({ name, start, stop, onStatus }) {
  if (!process.send) {
    console.error(`The ${name} is started by the supervisor. Run "npm run dev" instead.`);
    process.exit(1);
  }
  // Ctrl+C reaches every process in the console. The supervisor alone decides the order of stopping.
  for (const signal of ['SIGINT', 'SIGBREAK', 'SIGHUP']) process.on(signal, () => {});

  let log;
  let close = () => {};
  let heartbeat;
  let stopping = false;

  // The supervisor may disappear at any moment, and then a message can't be delivered.
  const send = (msg) => { if (process.connected) process.send(msg, () => {}); };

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
      await start?.({ config: msg.config, log });
      if (stopping) return;
      heartbeat = setInterval(() => send({ type: 'alive' }), msg.heartbeatMs);
      log.info('started');
      send({ type: 'ready' });
    } else if (msg.type === 'shutdown') {
      finish('stopping');
    } else if (msg.type === 'status') {
      onStatus?.(msg.status);
    }
  });
}
