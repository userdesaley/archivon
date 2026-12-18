import { runWorker } from '../shared/worker.js';

// Indexing starts with the storage milestone. For now this part only reports that it is alive.
runWorker({ name: 'indexer' });
