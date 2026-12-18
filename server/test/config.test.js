import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ConfigError, loadConfig, parseConfig } from '../src/shared/config.js';
import { ROOT } from '../src/shared/paths.js';
import { settings } from './helpers.js';

const FILE = 'C:\\data\\app.json';
const changed = (change) => {
  const s = settings();
  change(s);
  return JSON.stringify(s);
};

test('the example settings file is valid', () => {
  const file = path.join(ROOT, 'config', 'app.example.json');
  assert.equal(parseConfig(readFileSync(file, 'utf8'), file).web.host, '127.0.0.1');
});

test('the data folder starts at the settings file, and a Notepad mark is accepted', () => {
  const config = parseConfig(`\uFEFF${changed((s) => { s.dataDir = 'sub'; })}`, FILE);
  assert.equal(config.dataDir, 'C:\\data\\sub');
});

const MISTAKES = {
  'web.port': [(s) => { s.web.port = 'x'; }, (s) => { s.web.port = 0; }, (s) => { s.web.port = 70000; }, (s) => { delete s.web.port; }],
  'web.host': [(s) => { s.web.host = '0.0.0.0'; }, (s) => { s.web.host = '192.0.2.10'; }, (s) => { s.web.host = ''; }],
  'web.basePath': [(s) => { s.web.basePath = 'nvr'; }, (s) => { s.web.basePath = '/nvr'; }, (s) => { s.web.basePath = '/../'; }],
  'logs.level': [(s) => { s.logs.level = 'loud'; }],
  'logs.keepFiles': [(s) => { s.logs.keepFiles = 0; }, (s) => { s.logs.keepFiles = 1.5; }],
  'logs.maxFileMb': [(s) => { s.logs.maxFileMb = -1; }],
  dataDir: [(s) => { s.dataDir = ''; }],
  'recorder.workDir': [(s) => { s.recorder = { workDir: '\\\\server\\share' }; }, (s) => { s.dataDir = '\\\\server\\share'; }], // clean-ok: a made-up share
  'database.uri': [(s) => { s.database = { uri: '127.0.0.1:27017' }; }, (s) => { s.database = { uri: 'mongodb://127.0.0.1:27017' }; }],
  'storage.checkHours': [(s) => { s.storage = { checkHours: 0 }; }],
  'recorder.minFreeGb': [(s) => { s.recorder = { minFreeGb: -1 }; }],
  'prot': [(s) => { s.web.prot = 1; }],
};
for (const [field, changes] of Object.entries(MISTAKES)) {
  test(`a wrong ${field} is named in the message`, () => {
    for (const change of changes) {
      assert.throws(() => parseConfig(changed(change), FILE),
        (e) => e instanceof ConfigError && e.message.includes(field) && e.message.includes(FILE));
    }
  });
}

test('broken JSON and a missing file give a clear message', () => {
  assert.throws(() => parseConfig('{', FILE), (e) => e instanceof ConfigError && /not valid JSON/.test(e.message));
  assert.throws(() => loadConfig('C:\\no\\such\\app.json'), (e) => e instanceof ConfigError && /could not be read/.test(e.message));
});
