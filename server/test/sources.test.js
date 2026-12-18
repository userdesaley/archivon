import assert from 'node:assert/strict';
import test from 'node:test';
import { buildArgs } from '../src/recorder/ffmpeg.js';
import { parseSources } from '../src/recorder/sources.js';
import { ListError } from '../src/shared/list-file.js';
import { camera } from './helpers.js';

const read = (list, before) => parseSources(JSON.stringify(list), before);
const mistakes = (list, before) => {
  try { read(list, before); } catch (e) { assert.ok(e instanceof ListError); return e.lines; }
  return [];
};
const multicast = (over) => camera(5000, { protocol: 'udp-multicast', address: '233.252.0.10', networkCard: '192.0.2.20', ...over });

test('a good list is read, and missing values get their defaults', () => {
  const [a, b] = read([camera(5000), multicast({ slug: 'gate-north', preset: 'wan', enabled: false })]);
  assert.deepEqual([a.audio, a.enabled, a.preset], [false, true, 'lan']);
  assert.deepEqual([b.slug, b.enabled, b.preset], ['gate-north', false, 'wan']);
  assert.deepEqual(parseSources('\uFEFF[]'), []);
});

const WRONG = {
  id: ['x', '', undefined],
  slug: ['Gate', 'gate north', 'gate--a', '-a', 'a/b', '..', 'a\\b', 'con', 'lpt1', '', 'שער', 'a'.repeat(41), '%Y'],
  name: ['', '   ', 5],
  port: [0, 70000, '5000', 1.5],
  address: ['cam.example.com', '192.0.2.999', '192.0.2.10:80', '127.0.0.1?x=1', '-i', '239.1.1.1'], // clean-ok: made-up wrong values
  preset: ['fast'],
  audio: ['yes'],
  location: ['main', 5],
};
for (const [field, values] of Object.entries(WRONG)) {
  test(`a wrong ${field} is named, with its camera`, () => {
    for (const value of values) {
      const [line] = mistakes([camera(5000), camera(5001, { [field]: value })]);
      assert.match(line ?? `accepted: ${value}`, new RegExp(`^camera 2.*: ${field}: `), `${field}=${value}`);
    }
  });
}

test('other mistakes are named too', () => {
  assert.match(mistakes([camera(1, { protocol: 'rtsp' })])[0], /camera 1 .*protocol/);
  assert.match(mistakes([multicast({ address: '192.0.2.10' })])[0], /address: must be a multicast address/);
  assert.match(mistakes([multicast({ networkCard: 'eth0' })])[0], /networkCard/);
  assert.match(mistakes([camera(1, { ffmpegArgs: '-f null' })])[0], /ffmpegArgs/);
  assert.match(mistakes({ a: 1 })[0], /must be a list/);
  assert.throws(() => parseSources('[{'), ListError);
});

test('two cameras can not share an id, a slug, or an address with port', () => {
  const a = camera(5000);
  assert.match(mistakes([a, camera(5001, { id: a.id })])[0], /camera 2 .*id: already used by camera 1/);
  assert.match(mistakes([a, camera(5001, { slug: a.slug })])[0], /slug: already used/);
  assert.match(mistakes([a, camera(5000)])[0], /address and port: already used/);
});

test('a slug never changes, but a name may', () => {
  const a = camera(5000);
  const before = read([a]);
  assert.match(mistakes([{ ...a, slug: 'other' }], before)[0], /slug: can't change/);
  assert.equal(read([{ ...a, name: 'New' }], before)[0].name, 'New');
});

test('the arguments for FFmpeg follow the rules', () => {
  const options = { runDir: 'C:\\data\\100% safe', segmentS: 60, studyS: 5 };
  const args = buildArgs(read([multicast()])[0], options);
  const after = (name) => args[args.indexOf(name) + 1];
  assert.equal(after('-timeout'), '5000000');
  assert.equal(after('-localaddr'), '192.0.2.20');
  assert.equal(after('-i'), 'udp://233.252.0.10:5000');
  assert.equal(after('-c:v'), 'copy');
  assert.equal(after('-segment_time'), '60');
  assert.equal(after('-segment_format'), 'mpegts');
  assert.equal(after('-segment_format_options'), 'flush_packets=1');
  assert.ok(args.includes('-an'));
  assert.equal(args.at(-1), 'C:\\data\\100%% safe\\%Y%m%dT%H%M%S.ts');
  assert.ok(args.indexOf('-timeout') < args.indexOf('-i'), 'options of the input come before it');
  const loud = buildArgs(read([camera(5000, { audio: true, preset: 'wan' })])[0], options);
  assert.ok(!loud.includes('-an') && loud.includes('aac') && loud.includes('15000000'));
});
