import { runWorker } from '../shared/worker.js';
import { Indexer } from './indexer.js';

let indexer;

runWorker({
  name: 'indexer',
  start({ config, log, tell }) {
    indexer = new Indexer({ config, log });
    indexer.on('status', (status) => tell('web', 'indexing', status));
    indexer.on('entered', () => tell('mover', 'entered'));
    indexer.start();
  },
  onEvent(name, data) {
    if (name === 'file-finished') indexer?.finished(data);
    if (name === 'moved') indexer?.moved();
  },
  stop: () => indexer?.stop(),
});
