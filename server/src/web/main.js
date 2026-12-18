import { runWorker } from '../shared/worker.js';
import { createApp } from './app.js';

let parts = [];
let cameras = null;                                              // the last report of the recorder, and when it came
let server;

runWorker({
  name: 'web',
  onStatus: (status) => { parts = status; },
  onEvent(name, data) {
    if (name === 'cameras') cameras = { ...data, at: Date.now() };
  },
  async start({ config, log }) {
    const { host, port, basePath } = config.web;
    const app = createApp({ basePath, getParts: () => parts, getCameras: () => cameras, log });
    try {
      server = await new Promise((resolve, reject) => {
        const s = app.listen(port, host, (e) => (e ? reject(e) : resolve(s)));
      });
    } catch (e) {
      if (e.code === 'EADDRINUSE') console.error(`web: port ${port} is used by another program`);
      throw e;
    }
    log.info({ host, port }, 'listening');
  },
  async stop() {
    if (!server) return;
    const closed = new Promise((resolve) => { server.close(resolve); });
    server.closeAllConnections();
    await closed;
  },
});
