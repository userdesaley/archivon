import { runWorker } from '../shared/worker.js';

let log;

// Checking, indexing and moving files starts with the next milestone. For now each finished file is only noted.
runWorker({
  name: 'indexer',
  start: (context) => { log = context.log; },
  onEvent(name, data) {
    if (name === 'file-finished') log?.info(data, 'file finished');
  },
});
