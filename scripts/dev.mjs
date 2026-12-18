// Starts Archivon for development, with its data in .dev-data/ next to the code.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dir = process.env.ARCHIVON_DEV_DATA ?? path.join(root, '.dev-data');
const file = path.join(dir, 'app.json');
mkdirSync(dir, { recursive: true });
if (!existsSync(file)) copyFileSync(path.join(root, 'config', 'app.example.json'), file);

process.env.ARCHIVON_CONFIG ??= file;
await import('../server/src/supervisor/main.js');
