import { runWorker } from '../../src/shared/worker.js';

// A worker with a chosen fault, for the supervisor tests.
const [name, fault] = process.argv.slice(2);

if (fault === 'crash') process.exit(7);

runWorker({
  name,
  async start() {
    if (fault === 'slow-start') await new Promise((resolve) => { setTimeout(resolve, 3000); });
    if (fault === 'freeze') setTimeout(() => { for (;;); }, 300);
  },
  stop() {
    return fault === 'never-stops' ? new Promise(() => {}) : undefined;
  },
});
