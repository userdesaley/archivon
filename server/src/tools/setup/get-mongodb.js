import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, rename, rm, stat } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { createInflateRaw } from 'node:zlib';
import { MongoClient } from 'mongodb';

const run = promisify(execFile);

/**
 * The one version that was tested, from MongoDB's own server. The ZIP file has 817 MB, but nearly all of it is for the
 * developers of MongoDB. `at` and `packed` say where each needed part is, `sha256` is the unpacked file.
 */
export const MONGODB = {
  version: '8.2.5',
  zip: 'mongodb-windows-x86_64-8.2.5.zip',
  url: 'https://fastdl.mongodb.org/windows/mongodb-windows-x86_64-8.2.5.zip',
  program: { name: 'mongod.exe', at: 37_595, packed: 30_137_611, sha256: '2a9d88831c74c85f1290e30251a75ad35a03c1172a981efbfb65e567298d581b' },
  licences: [
    { name: 'LICENSE-Community.txt', at: 65, packed: 10_425, sha256: '09d99ca61eb07873d5334077acba22c33e7f7d0a9fa08c92734e0ac8430d6e27' },
    { name: 'THIRD-PARTY-NOTICES', at: 17_021, packed: 19_567, sha256: 'd4eaf1830e45a769ec776302acfab7d0ad8c084e4ed335264e4fb9d35575e4ac' },
  ],
  // The component of Microsoft that mongod.exe needs. A new Windows may not have it.
  runtime: { name: 'vc_redist.x64.exe', at: 792_415_711, packed: 25_071_019, sha256: '37ed59a66699c0e5a7ebeef7352d7c1c2ed5ede7212950a1b0a8ee289af4a95b' },
};

/** Something a person can do something about. */
export class MongoError extends Error {}

/** Cuts `length` bytes, from `skip` on, out of a stream, and ends the stream there. */
async function* cut(stream, skip, length) {
  let [before, left] = [skip, length];
  for await (const chunk of stream) {
    if (before >= chunk.length) { before -= chunk.length; continue; }
    const piece = chunk.subarray(before, before + left);
    before = 0;
    left -= piece.length;
    if (piece.length) yield piece;
    if (!left) return;
  }
  throw new Error('the file ended too early');
}

/** The bytes of a ZIP entry behind its own header, whose length is only known after reading its beginning. */
async function* contentOf(bytes, packed) {
  let head = Buffer.alloc(0);
  let left = packed;
  for await (const chunk of bytes) {
    let data = chunk;
    if (head) {
      head = Buffer.concat([head, chunk]);
      if (head.length < 30) continue;
      if (head.readUInt32LE(0) !== 0x04034b50) throw new Error('this is not the expected ZIP file');
      const begin = 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      if (head.length < begin) continue;
      data = head.subarray(begin);
      head = null;
    }
    data = data.subarray(0, left);
    left -= data.length;
    if (data.length) yield data;
    if (!left) return;
  }
  throw new Error('the file ended too early');
}

const HEADER = 1_024;                                             // more than any header of an entry here

async function open(source, { at, packed }, { signal, size }) {
  if (source.file) return createReadStream(source.file, { start: at, end: Math.min(at + packed + HEADER, size) - 1 });
  const res = await fetch(source.url, { headers: { range: `bytes=${at}-${at + packed + HEADER - 1}` }, signal, redirect: 'error' });
  if (res.status === 206) return Readable.fromWeb(res.body);
  // A server between here and there may give only the whole file. Then what comes before is read and forgotten.
  if (res.status === 200) return Readable.from(cut(Readable.fromWeb(res.body), at, packed + HEADER));
  await res.body?.cancel();
  throw new Error(`the server answered ${res.status}`);
}

/** Gets one part into `to`. The file exists only when its fingerprint is right. */
async function getPart(source, part, to, { tries, silentMs, waitMs }) {
  for (let i = 1; ; i += 1) {
    const stop = new AbortController();
    let timer;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(new Error('nothing came for too long')), silentMs); };
    const file = `${to}.part`;
    try {
      alive();
      const hash = createHash('sha256');
      const size = source.file ? (await stat(source.file)).size : 0;
      await pipeline(
        await open(source, part, { signal: stop.signal, size }),
        async function* watch(stream) { for await (const c of stream) { alive(); yield c; } },
        (stream) => contentOf(stream, part.packed),
        createInflateRaw(),
        async function* count(stream) { for await (const c of stream) { hash.update(c); yield c; } },
        createWriteStream(file, { flush: true }),
        { signal: stop.signal },
      );
      if (hash.digest('hex') !== part.sha256) throw Object.assign(new MongoError(`${part.name} is not the file that was tested. It was deleted.`), { final: true });
      await rename(file, to);
      return;
    } catch (e) {
      await rm(file, { force: true });
      if (e.final || source.file || ['ENOSPC', 'EACCES', 'EPERM'].includes(e.code) || i >= tries) throw e;
      await new Promise((resolve) => { setTimeout(resolve, waitMs * i); });
    } finally { clearTimeout(timer); }
  }
}

const freePort = () => new Promise((resolve, reject) => { const s = net.createServer().once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const DLL_MISSING = new Set([0xC0000135, 0xC0000139]);            // a library, or a function in an old one

/** Really starts the program with an empty database. Some computers are too old for it, and only this shows it. */
export async function tryMongod(mongod, folder, limitMs = 60_000) {
  const data = await mkdtemp(path.join(folder, 'try-'));
  const port = await freePort();
  const child = spawn(mongod, ['--dbpath', data, '--port', String(port), '--bind_ip', '127.0.0.1', '--logpath', path.join(data, 'log.txt'), '--setParameter', 'diagnosticDataCollectionEnabled=false'], { windowsHide: true, stdio: 'ignore' });
  const ended = new Promise((resolve) => { child.once('exit', (code) => resolve({ code: code >>> 0 })); child.once('error', (e) => resolve({ error: e.message })); });
  const client = new MongoClient(`mongodb://127.0.0.1:${port}/?directConnection=true`, { serverSelectionTimeoutMS: limitMs });
  try {
    const answer = await Promise.race([ended, client.db('admin').command({ ping: 1 }).then(() => 'works', (e) => ({ error: e.message }))]);
    if (answer === 'works') return { works: true };
    return { works: false, runtimeMissing: DLL_MISSING.has(answer.code), why: answer.error ?? `0x${answer.code.toString(16).toUpperCase()}` };
  } finally {
    await client.close().catch(() => {});
    child.kill('SIGKILL');
    await ended;
    await rm(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
}

/** Microsoft's installer: 0 done, 1638 a newer one is there, 3010 done and Windows wants a restart some time. */
async function installRuntime(file) {
  try { await run(file, ['/install', '/quiet', '/norestart'], { windowsHide: true, timeout: 300_000 }); } catch (e) { if (![1638, 3010].includes(e.code)) throw new MongoError(`The Microsoft Visual C++ component could not be installed (${e.code ?? e.message}).`); }
}

/**
 * Puts a tested and working MongoDB into `folder`, and returns the path of mongod.exe. `beside` is a folder in which the
 * user may have put the ZIP file, for a computer without internet.
 */
export async function getMongodb({ folder, beside = null, say = () => {}, url = MONGODB.url, parts = MONGODB, runtime = installRuntime, attempt = tryMongod, times = {} }) {
  const how = { tries: 4, silentMs: 60_000, waitMs: 2_000, ...times };
  await mkdir(folder, { recursive: true });
  const zip = beside && (await readdir(beside).catch(() => [])).find((f) => f.toLowerCase() === parts.zip);
  const source = zip ? { file: path.join(beside, zip) } : { url };
  const get = async (part) => {
    const to = path.join(folder, part.name);
    try { await getPart(source, part, to, how); } catch (e) {
      if (e instanceof MongoError) throw e;
      if (e.code === 'ENOSPC') throw new MongoError('There is not enough space on the disk for MongoDB.', { cause: e });
      if (zip) throw new MongoError(`${zip} is damaged or not the right file. Please download it again.`, { cause: e });
      throw new MongoError(`MongoDB could not be downloaded (${e.cause?.code ?? e.message}). Check the internet connection and try again. Without internet, put this file beside the Setup file:\n${parts.url}`, { cause: e });
    }
    return to;
  };
  say(zip ? 'Unpacking MongoDB …' : 'Downloading MongoDB …');
  for (const l of parts.licences) await get(l);
  const mongod = await get(parts.program);
  say('Trying MongoDB …');
  let result = await attempt(mongod, folder);
  if (!result.works && result.runtimeMissing) {
    say('Adding a component of Microsoft that is missing …');
    const file = await get(parts.runtime);
    await runtime(file);
    await rm(file, { force: true });
    result = await attempt(mongod, folder);
  }
  if (!result.works) throw new MongoError(`MongoDB ${parts.version} does not run on this computer (${result.why}). The processor or Windows is probably too old for it.`);
  return mongod;
}
