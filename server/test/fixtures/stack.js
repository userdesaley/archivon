import { readFileSync } from 'node:fs';
import { Indexer } from '../../src/indexer/indexer.js';
import { Mover } from '../../src/mover/mover.js';

// The indexer and the mover in one program, for the test that kills it again and again.
const { config, timing, locationTiming } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const log = { info() {}, warn() {}, error: (a, b) => console.error(b, a.message ?? a) };
const indexer = new Indexer({ config, log, timing });
const mover = new Mover({ config, log, locationTiming });
indexer.on('entered', () => mover.entered());
indexer.start();
await mover.start();
