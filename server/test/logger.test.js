import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { openLog } from '../src/shared/logger.js';
import { mask } from '../src/shared/mask.js';
import { settings, tempDir, waitFor } from './helpers.js';

const SECRET = 'Made-Up-7'; // clean-ok: made up, to prove that the log hides it

test('passwords never reach a log file', async (t) => {
  const dir = tempDir(t);
  const { log, close } = await openLog({ ...settings(), dataDir: dir }, 'web');
  const url = `rtsp://viewer:${SECRET}@192.0.2.10:554/main`;
  log.info(`opening ${url}`);
  log.info({ url, nested: { list: [url] }, password: SECRET, dbPassword: SECRET, headers: { Authorization: SECRET } }, 'opening %s', url);
  log.error(new Error(`failed: ${url}`));
  log.error({ err: new Error('outer', { cause: new Error(url) }) }, 'failed');
  log.info(`rtsp://viewer:p@ss/${SECRET}@192.0.2.10/x and http://192.0.2.10/a?user=b&password=${SECRET}&x=1`); // clean-ok: made up
  close();
  const file = path.join(dir, 'logs', readdirSync(path.join(dir, 'logs'))[0]);
  const text = readFileSync(file, 'utf8');
  assert.equal(text.trim().split('\n').length, 5);
  assert.ok(!text.includes(SECRET), 'the password is in the log');
  assert.ok(!text.includes('viewer:'), 'the user name is in the log');
  assert.ok(text.includes('192.0.2.10:554/main'), 'the address itself must stay readable');
  assert.ok(text.includes('x=1'));
  for (const line of text.trim().split('\n')) JSON.parse(line);
});

test('ordinary values stay as they are', () => {
  assert.deepEqual(mask({ a: 1, b: null, c: 'http://192.0.2.10/', d: [true], password: null }),
    { a: 1, b: null, c: 'http://192.0.2.10/', d: [true], password: null });
});

test('logs rotate, and only old logs of the same part are removed', async (t) => {
  const dir = tempDir(t);
  const logs = path.join(dir, 'logs');
  mkdirSync(logs);
  const others = ['archivon-web.1.log', 'archivon-web-notes.1.log', 'notes.txt', 'camera.1.log', 'archivon-recorder.txt'];
  for (const f of others) writeFileSync(path.join(logs, f), 'keep me');
  writeFileSync(path.join(dir, 'recording_1.mp4'), 'keep me');

  const config = { ...settings({ logs: { maxFileMb: 0.01, keepFiles: 2 } }), dataDir: dir };
  const { log, close } = await openLog(config, 'recorder');
  const mine = () => readdirSync(logs).filter((f) => /^archivon-recorder\.\d+\.log$/.test(f));
  const numbers = new Set();
  for (let i = 0; i < 60; i += 1) {
    log.info({ filler: 'x'.repeat(1500) }, 'line');
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    for (const f of mine()) numbers.add(f);
  }
  close();
  assert.ok(numbers.size >= 5, `only ${numbers.size} files were ever made`);
  await waitFor('old logs to be removed', () => mine().length <= 3);
  assert.ok(mine().length >= 2);
  for (const f of others) assert.equal(readFileSync(path.join(logs, f), 'utf8'), 'keep me', f);
  assert.equal(readFileSync(path.join(dir, 'recording_1.mp4'), 'utf8'), 'keep me');
});
