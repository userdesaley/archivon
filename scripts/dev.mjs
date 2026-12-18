// Starts Archivon for development, with all its data in .dev-data/ next to the code.
// It brings its own small database on port 27117, so a MongoDB service on this computer is never used.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { dataDir as dir, dbPort as port, root } from './dev-env.mjs';
import { buildUi } from './build-ui.mjs';
import { findMongod, mongodArgs } from './mongod.mjs';

buildUi();
const file = path.join(dir, 'app.json');
const folders = path.join(dir, 'locations.json');
mkdirSync(path.join(dir, 'db'), { recursive: true });
if (!existsSync(file)) copyFileSync(path.join(root, 'config', 'app.example.json'), file);
if (!existsSync(folders)) {
  writeFileSync(folders, `${JSON.stringify([{ id: '6f1d3c52-0c55-4f0e-8a3e-1d0d8a1f0100', name: 'תיקיית הפיתוח', root: path.join(dir, 'recordings'), default: true }], null, 2)}\n`);
}

const mongod = findMongod();
if (mongod) {
  // Ctrl+C reaches it too, and it then closes its files properly.
  const db = spawn(mongod, mongodArgs(path.join(dir, 'db'), port, path.join(dir, 'db.log')), { windowsHide: true, stdio: 'ignore' });
  db.on('exit', (code) => { if (code) console.log(`The development database ended with code ${code}. See ${path.join(dir, 'db.log')}`); });
} else console.log('mongod.exe was not found, so files are recorded but not entered. Install MongoDB, or set ARCHIVON_MONGOD.');

await import('../server/src/supervisor/main.js');
