// Makes or restores a backup of the development start: npm run backup -- --help
import './dev-env.mjs';

await import('../server/src/tools/backup.js');
