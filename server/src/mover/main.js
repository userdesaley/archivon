import { AskError, runWorker } from '../shared/worker.js';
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
  onAsk(name, data) {
    if (name === 'check-folder') return mover.tryFolder(data);
    if (name === 'marked') return mover.marked();
    if (name === 'confirm-deletion') return mover.confirmDeletion(data.id);
    if (name === 'find') return mover.find(data.id);
    if (name === 'adopt') return mover.adopt(data.id);
    if (name === 'compare') return mover.compare(data.id);
    if (name === 'confirm-missing') return mover.confirmMissing(data.id, data.token);
    throw new AskError('not-found');
  },
  stop: () => mover?.stop(),
});
