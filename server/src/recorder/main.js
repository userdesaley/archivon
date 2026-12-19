import { AskError, runWorker } from '../shared/worker.js';
import { openLog } from '../shared/logger.js';
import { Recorder } from './recorder.js';

let recorder;

runWorker({
  name: 'recorder',
  async start({ config, log, tell }) {
    recorder = new Recorder({ config, log, openLog: (part) => openLog(config, part) });
    recorder.on('status', (status) => tell('web', 'cameras', status));
    recorder.on('file', (file) => tell('indexer', 'file-finished', file));
    await recorder.start();
  },
  onAsk(name, data) {
    if (name === 'restart-camera') return recorder.restart(data.id);
    if (name === 'try-camera') return recorder.try(data.source, data.secret);
    if (name === 'camera-past') return recorder.past(data.id);
    if (name === 'versions') return recorder.versions();
    throw new AskError('not-found');
  },
  onInterrupt: () => recorder?.interrupted(),
  stop: () => recorder?.stop(),
});
