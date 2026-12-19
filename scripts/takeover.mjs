// Takes over the old system's data into the development start: npm run takeover -- --help
import './dev-env.mjs';

await import('../server/src/tools/takeover.js');
