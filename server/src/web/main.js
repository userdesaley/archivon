import { Accounts } from '../shared/accounts.js';
import { Database } from '../shared/database.js';
import { runWorker } from '../shared/worker.js';
import { createApp } from './app.js';

let parts = [];
const reports = {};                                              // the last report of each part, and when it came
let server;
let db = null;
let accounts = null;
let alerts = null;

runWorker({
  name: 'web',
  onSettings: (config) => accounts?.setRules(config.access),
  onStatus: (status) => { parts = status; },
  onEvent(name, data) {
    if (['cameras', 'indexing', 'storage'].includes(name)) reports[name] = { ...data, at: Date.now() };
  },
  async start({ config, log, ask }) {
    const { host, port, basePath } = config.web;
    db = config.database.uri ? new Database(config.database.uri) : null;
    accounts = db ? new Accounts(db, config.access) : null;
    const app = createApp({ basePath, accounts, db, config, getState: () => ({ parts, reports }), ask, log });
    try {
      server = await new Promise((resolve, reject) => {
        const s = app.listen(port, host, (e) => (e ? reject(e) : resolve(s)));
      });
    } catch (e) {
      if (e.code === 'EADDRINUSE') console.error(`web: port ${port} is used by another program`);
      throw e;
    }
    ({ alerts } = app);
    await alerts.start();
    log.info({ host, port }, 'listening');
  },
  async stop() {
    if (!server) return;
    const closed = new Promise((resolve) => { server.close(resolve); });
    server.closeAllConnections();
    await closed;
    await alerts?.stop();
    await db?.close();
  },
});
