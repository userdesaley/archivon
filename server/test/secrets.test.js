import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { feedFor, secretWords } from '../src/recorder/input.js';
import { parseSources } from '../src/recorder/sources.js';
import { readAddress, takeApart, typeOf } from '../src/shared/camera-address.js';
import { Secrets } from '../src/shared/secrets.js';
import { camerasFrom } from '../src/web/csv.js';
import { tempDir } from './helpers.js';

const ORIGIN = 'rtsp://cam.test';
const A = '00000000-0000-4000-8000-0000000000a1';
const B = '00000000-0000-4000-8000-0000000000b2';

test('passwords are kept encrypted, and a second program reads them', async (t) => {
  const dir = tempDir(t);
  const [web, recorder] = [new Secrets(dir), new Secrets(dir)];
  assert.equal(await web.load(), true);
  assert.equal(await web.load(), false);
  await web.change({ [A]: { origin: ORIGIN, password: 'first word' }, [B]: { origin: ORIGIN, password: 'סוד' } }); // clean-ok: made-up
  const file = readFileSync(path.join(dir, 'secrets.json'), 'utf8');
  assert.doesNotMatch(file, /first word|סוד|cam\.test/);
  await recorder.load();
  assert.deepEqual([recorder.get(A).password, recorder.get(B).password, recorder.damaged], ['first word', 'סוד', false]);
  await Promise.all([web.change({ [A]: null }), web.change({ [B]: { origin: ORIGIN, password: 'x2' } })]); // clean-ok: made-up
  assert.equal(await recorder.load(), true);
  assert.deepEqual([recorder.get(A), recorder.get(B).password], [null, 'x2']);
  await web.change({}, []);
  await recorder.load();
  assert.equal(recorder.get(B), null, 'the password of a removed camera goes');
});

test('a damaged file, an exchanged entry, and a lost key harm only what they touch', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'secrets.json');
  const key = path.join(dir, 'state', 'secrets.key');
  const s = new Secrets(dir);
  const secret = (password) => ({ origin: ORIGIN, password });
  await s.change({ [A]: secret('aaa'), [B]: secret('bbb') });
  const whole = JSON.parse(readFileSync(file, 'utf8'));
  // The entry of one camera under the name of another
  writeFileSync(file, JSON.stringify({ ...whole, entries: { [A]: whole.entries[B], [B]: whole.entries[B] } }));
  await s.load();
  assert.deepEqual([s.get(A), s.get(B).password, s.damaged], [null, 'bbb', true]);
  await s.change({ [A]: secret('new') });
  assert.deepEqual([s.get(A).password, s.get(B).password, s.damaged], ['new', 'bbb', false]);

  for (const bad of ['{', '[]', '{"version":2}', '', 'null']) {
    writeFileSync(file, bad);
    await s.load();
    assert.deepEqual([s.get(A), s.damaged], [null, true], bad);
  }
  await s.change({ [A]: secret('again') });
  assert.equal(s.get(A).password, 'again');
  assert.equal(readdirSync(dir).filter((f) => f.includes('.damaged-')).length, 1, 'the damaged file is kept');

  rmSync(key);
  await s.load();
  assert.deepEqual([s.get(A), s.damaged], [null, true]);
  await s.change({ [B]: secret('after') });
  assert.deepEqual([s.get(A), s.get(B).password, s.damaged], [null, 'after', true], 'the old one may still be saved by bringing the key back');
});

test('pasted addresses are taken apart', () => {
  const p = (x) => { const { url, user, password, end } = takeApart(x); return [url, user, password, end]; };
  assert.deepEqual(p('rtsp://192.0.2.5:554/s1?ch=1'), ['rtsp://192.0.2.5:554/s1?ch=1', undefined, undefined, undefined]);
  assert.deepEqual(p(' RTSP://admin:a%40b@cam.test/s1 '), ['rtsp://cam.test/s1', 'admin', 'a@b', undefined]); // clean-ok: made-up
  assert.deepEqual(p('rtsp://admin:a@b:c@cam.test:554/s@1'), ['rtsp://cam.test:554/s@1', 'admin', 'a@b:c', undefined]); // clean-ok: made-up
  assert.deepEqual(p('rtsp://admin:a/b?c#d@cam.test/s1'), ['rtsp://cam.test/s1', 'admin', 'a/b?c#d', undefined]); // clean-ok: made-up
  assert.deepEqual(p('http://cam.test/s@1'), ['http://cam.test/s@1', undefined, undefined, undefined]);
  assert.deepEqual(p('http://cam@cam.test/x'), ['http://cam.test/x', 'cam', undefined, undefined]); // clean-ok: made-up
  assert.deepEqual(p('http://cam.test:81/v.ts?user=a&password=b'), ['http://cam.test:81/', undefined, undefined, '/v.ts?user=a&password=b']); // clean-ok: made-up
  assert.deepEqual(['rtsp://x', 'http://x/a.M3U8?b', 'https://x/a', 'rtmp://x/a', 'ftp://x', '10'].map(typeOf), ['rtsp', 'hls', 'http', 'rtmp', null, null]);
  for (const bad of ['rtsp://', 'rtsp:///x', 'rtsp://a b/', "rtsp://a/'x", 'rtsp://a/\nfile x', 'rtsp://a:99999/', 'rtsp://a:0/', 'rtsp://a/"', 'rtsp://a/שלום', 'rtsp://a\\b/', 'rtsp://-a/', `rtsp://a/${'x'.repeat(500)}`]) assert.equal(readAddress(bad), null, bad);
  for (const good of ['rtsp://[fe80::1]:554/x', 'http://a', 'https://cam-1.test/a/b;c=1?d=%20&e=(1)']) assert.ok(readAddress(good), good);
});

const base = (over) => ({ id: A, slug: 'a', name: 'A', ...over });
const read = (over) => { try { return parseSources(JSON.stringify([base(over)]))[0]; } catch (e) { return e.issues.map((i) => i.field).join(); } };

test('the camera file takes the new types, and never a password', () => {
  assert.equal(read({ protocol: 'rtsp', url: 'rtsp://cam.test/s' }).transport, 'tcp');
  assert.equal(read({ protocol: 'http', url: 'https://cam.test/s' }).anyCertificate, false);
  assert.equal(read({ protocol: 'hls', url: 'http://cam.test/s.m3u8', user: 'me' }).user, 'me');
  assert.equal(read({ protocol: 'rtmp', url: 'rtmp://cam.test/a/b' }).protocol, 'rtmp');
  for (const bad of [{ protocol: 'rtsp', url: 'http://cam.test/' }, { protocol: 'http', url: 'file:///c:/x' }, { protocol: 'hls', url: 'concat:x' }, { protocol: 'rtmp', url: 'rtmp://a:b@cam.test/x' }, { protocol: 'http', url: 'http://cam.test/?password=x' }, { protocol: 'rtsp' }]) assert.equal(read(bad), 'url', JSON.stringify(bad)); // clean-ok: made-up
  assert.equal(read({ protocol: 'rtsp', url: 'rtsp://cam.test/', user: 'a:b' }), 'user');
  assert.equal(read({ protocol: 'rtsp', url: 'rtsp://cam.test/', password: 'x' }), 'password'); // clean-ok: made-up
  const two = [base({ protocol: 'rtsp', url: 'rtsp://cam.test/s' }), base({ id: B, slug: 'b', protocol: 'rtsp', url: 'rtsp://cam.test/s' })];
  assert.throws(() => parseSources(JSON.stringify(two)), (e) => e.issues[0].field === 'url' && e.issues[0].code === 'duplicate');
});

test('nothing in a password can add a line or an option for FFmpeg', () => {
  const source = read({ protocol: 'rtsp', url: 'rtsp://cam.test/s', user: "a'b" });
  const password = "x'\nfile 'C:/secret'\n\\%#שלום !()*";
  const text = feedFor(source, { origin: ORIGIN, password }, { studyS: 5 });
  const lines = text.trim().split('\n');
  assert.equal(lines.length, 7);
  assert.match(lines[1], /^file 'rtsp:\/\/[\x21-\x26\x28-\x7e]+@cam\.test\/s'$/);
  assert.equal(decodeURIComponent(lines[1].match(/:([^:@]+)@/)[1]), password);
  assert.ok(lines.slice(2).every((l) => /^option \w+ [\w,]+$/.test(l)));
  const words = secretWords(source, { origin: ORIGIN, password });
  assert.ok(words.includes(password) && words.some((w) => lines[1].includes(w)));
  const tls = feedFor(read({ protocol: 'http', url: 'https://cam.test/s' }), null, { studyS: 5, authorities: 'C:\\שלום\\ca.pem' });
  assert.match(tls, /option tls_verify 1\noption ca_file ca\.pem\n/);
});

test('tables may have the new types with names and passwords', () => {
  const { cameras, missing } = camerasFrom('name,address,user,password,type\nA,rtsp://cam.test/1,me,"p,w",\nB,http://cam.test/x,,,HLS\nC,rtmp://cam.test/a/b,you,,'); // clean-ok: made-up
  assert.deepEqual(missing, []);
  assert.deepEqual(cameras.map((x) => [x.camera.protocol, x.camera.user, x.password]), [['rtsp', 'me', 'p,w'], ['hls', undefined, undefined], ['rtmp', 'you', '']]);
  assert.deepEqual(camerasFrom('name,address\nA,rtsp://cam.test/1\nB,127.0.0.1').missing, ['port']);
});
