import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { findMongod } from '../../scripts/mongod.mjs';
import { getMongodb, tryMongod } from '../src/tools/setup/get-mongodb.js';
import { cleanup, freePort, tempDir } from './helpers.js';

/** A small ZIP file that is built like the real one, and its list of parts. */
function madeUp() {
  const files = { 'LICENSE-Community.txt': Buffer.from('licence'), 'mongod.exe': Buffer.from(Array.from({ length: 400_000 }, (_, i) => (i * i) % 251)), 'vc_redist.x64.exe': Buffer.from('microsoft') };
  const parts = { version: '8.2.5', zip: 'mongodb-made-up.zip', url: 'https://example.test/mongodb-made-up.zip' };
  let zip = Buffer.alloc(0);
  const list = Object.entries(files).map(([name, data]) => {
    const packed = deflateRawSync(data);
    const full = Buffer.from(`folder/bin/${name}`);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(8, 8); head.writeUInt16LE(full.length, 26); head.writeUInt16LE(7, 28);
    const part = { name, at: zip.length, packed: packed.length, sha256: createHash('sha256').update(data).digest('hex') };
    zip = Buffer.concat([zip, head, full, Buffer.alloc(7), packed]);
    return part;
  });
  return { zip: Buffer.concat([zip, Buffer.alloc(3000)]), files, parts: { ...parts, licences: [list[0]], program: list[1], runtime: list[2] } };
}

async function create(t, answer) {
  const c = { ...madeUp(), folder: path.join(tempDir(t), 'mongodb'), asked: [], said: [] };
  const server = createServer((req, res) => {
    const [a, b] = (req.headers.range ?? '').match(/\d+/g).map(Number);
    c.asked.push([a, b]);
    if (answer?.(req, res, c, a, b)) return;
    res.writeHead(206, { 'content-range': `bytes ${a}-${b}/${c.zip.length}` }).end(c.zip.subarray(a, b + 1));
  });
  const port = await freePort();
  await new Promise((resolve) => { server.listen(port, '127.0.0.1', resolve); });
  cleanup(t, () => { server.closeAllConnections(); server.close(); });
  c.get = (over = {}) => getMongodb({ folder: c.folder, url: `http://127.0.0.1:${port}/x.zip`, parts: c.parts, say: (s) => c.said.push(s), attempt: async () => ({ works: true }), runtime: async () => { throw new Error('not expected'); }, times: { waitMs: 10, silentMs: 1_000 }, ...over });
  c.whole = () => { for (const n of ['mongod.exe', 'LICENSE-Community.txt']) assert.deepEqual(readFileSync(path.join(c.folder, n)), c.files[n], n); };
  c.nothing = () => assert.deepEqual(readdirSync(c.folder).filter((f) => /mongod|part/.test(f)), []);
  return c;
}

test('only the needed parts are fetched, and they are exactly right', async (t) => {
  const c = await create(t);
  assert.equal(await c.get(), path.join(c.folder, 'mongod.exe'));
  c.whole();
  assert.equal(c.asked.length, 2);
  assert.ok(!existsSync(path.join(c.folder, 'vc_redist.x64.exe')));
});

test('a server that gives only the whole file works too', async (t) => {
  const c = await create(t, (_, res, x) => { res.writeHead(200).end(x.zip); return true; });
  await c.get();
  c.whole();
});

test('a lost or silent connection is tried again', async (t) => {
  let n = 0;
  const c = await create(t, (_, res, x, a, b) => {
    n += 1;
    if (n === 2) { res.writeHead(206); res.write(x.zip.subarray(a, a + 500)); setTimeout(() => res.destroy(), 50); return true; }
    if (n === 3) { res.writeHead(206); res.write(x.zip.subarray(a, a + 500)); return true; }       // and then nothing more
    if (n === 4) { res.writeHead(503).end(); return true; }
    void b;
    return false;
  });
  await c.get({ times: { waitMs: 10, silentMs: 300, tries: 4 } });
  c.whole();
  assert.equal(n, 5);
});

test('a wrong file is deleted at once and never started', async (t) => {
  const c = await create(t);
  c.parts.program.sha256 = '0'.repeat(64);
  await assert.rejects(c.get({ attempt: async () => assert.fail('it was started') }), /not the file that was tested/);
  c.nothing();
  assert.equal(c.asked.length, 2, 'no second try');
});

test('without internet the message says which file to get, and that file beside the Setup works', async (t) => {
  const c = await create(t);
  const offline = { url: `http://127.0.0.1:${await freePort()}/x.zip`, times: { waitMs: 5, tries: 2 } };
  await assert.rejects(c.get(offline), /could not be downloaded \(ECONNREFUSED\)[^]*https:\/\/example\.test\/mongodb-made-up\.zip/);
  c.nothing();
  const beside = path.join(tempDir(t), 'Téléchargements שלי');
  mkdirSync(beside);
  writeFileSync(path.join(beside, 'MongoDB-Made-Up.zip'), c.zip.subarray(0, 900));
  await assert.rejects(c.get({ ...offline, beside }), /damaged or not the right file/);
  writeFileSync(path.join(beside, 'MongoDB-Made-Up.zip'), c.zip);
  await c.get({ ...offline, beside });
  c.whole();
  assert.equal(c.asked.length, 0);
});

test('a missing component of Microsoft is added, and a computer that is too old is told', async (t) => {
  const c = await create(t);
  const tries = [{ works: false, runtimeMissing: true, why: '0xC0000135' }, { works: true }];
  let added = null;
  await c.get({ attempt: async () => tries.shift(), runtime: async (f) => { added = readFileSync(f, 'utf8'); } });
  assert.equal(added, 'microsoft');
  assert.ok(!existsSync(path.join(c.folder, 'vc_redist.x64.exe')));
  await assert.rejects(c.get({ attempt: async () => ({ works: false, runtimeMissing: false, why: '0xC000001D' }) }), /does not run on this computer \(0xC000001D\)/);
});

test('trying MongoDB really starts it, and leaves nothing behind', async (t) => {
  const dir = tempDir(t);
  assert.deepEqual(await tryMongod(findMongod(), dir), { works: true });
  const no = await tryMongod(path.join(process.env.SystemRoot, 'System32', 'where.exe'), dir);
  assert.equal(no.works, false);
  assert.deepEqual(readdirSync(dir), []);
});
