import { Accounts } from '../shared/accounts.js';
import { Database } from '../shared/database.js';
import { runWorker } from '../shared/worker.js';
import { createApp } from './app.js';
import { BackupState } from './backup-state.js';
import { HttpsDoor } from './https.js';

let parts = [];
const reports = {};                                              // the last report of each part, and when it came
let server;
let db = null;
let accounts = null;
let alerts = null;
let door = null;
let live = null;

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
    const backup = config.backup.dir ? new BackupState(config) : null;
    const app = createApp({ basePath, accounts, db, config, getState: () => ({ parts, reports, own: { certificate: door?.status(), backup: backup?.status() } }), ask, log });
    try {
      server = await new Promise((resolve, reject) => {
        const s = app.listen(port, host, (e) => (e ? reject(e) : resolve(s)));
      });
    } catch (e) {
      if (e.code === 'EADDRINUSE') console.error(`web: port ${port} is used by another program`);
      throw e;
    }
    if (config.web.network) {
      door = new HttpsDoor({ network: config.web.network, dataDir: config.dataDir, app, log });
      await door.start();
    }
    ({ alerts, live } = app);
    await alerts.start();
    log.info({ host, port }, 'listening');
  },
  async stop() {
    live?.stop();
    await door?.stop();
    if (!server) return;
    const closed = new Promise((resolve) => { server.close(resolve); });
    server.closeAllConnections();
    await closed;
    await alerts?.stop();
    await db?.close();
  },
});
