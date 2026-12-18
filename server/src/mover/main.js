import { runWorker } from '../shared/worker.js';
import { Mover } from './mover.js';

let mover;

runWorker({
  name: 'mover',
  async start({ config, log, tell }) {
    mover = new Mover({ config, log });
    mover.on('status', (status) => tell('web', 'storage', status));
    mover.on('moved', () => tell('indexer', 'moved'));
    await mover.start();
  },
  onEvent(name) {
    if (name === 'entered') mover?.entered();
  },
  stop: () => mover?.stop(),
});
