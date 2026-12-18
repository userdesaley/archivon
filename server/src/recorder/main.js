import { runWorker } from '../shared/worker.js';

// Recording starts in the next milestone. For now this part only reports that it is alive.
runWorker({ name: 'recorder' });
