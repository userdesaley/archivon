import assert from 'node:assert/strict';
import test from 'node:test';
import { Health } from '../src/recorder/health.js';

const S = 1000;
/** A camera with a clock that we turn ourselves. */
function create() {
  const c = { now: 1_000_000 };
  const h = new Health(c.now);
  c.wait = (s) => { c.now += s * S; return h.state(c.now); };
  c.run = (s, fps = 25) => { for (let i = 0; i < s; i += 1) { c.now += S; h.data(c.now, fps); } return h.state(c.now); };
  c.end = (hadData = true) => { h.ended(c.now, hadData); return h.state(c.now); };
  c.state = () => h.state(c.now);
  return c;
}

test('a new camera is unknown, then healthy with its first data', () => {
  const c = create();
  assert.equal(c.state(), 'unknown');
  assert.equal(c.wait(14), 'unknown');
  assert.equal(c.run(1), 'healthy');
});

test('a camera that never sends becomes offline after 15 seconds', () => {
  const c = create();
  assert.equal(c.wait(15), 'offline');
});

test('silence: degraded after 5 seconds, offline after 15', () => {
  const c = create();
  c.run(30);
  assert.equal(c.wait(4.9), 'healthy');
  assert.equal(c.wait(0.1), 'degraded');
  assert.equal(c.wait(9.9), 'degraded');
  assert.equal(c.wait(0.1), 'offline');
});

test('healthy again only after 60 seconds of good data', () => {
  const c = create();
  c.run(30);
  assert.equal(c.end(), 'offline');
  c.wait(20);
  assert.equal(c.run(1), 'degraded');
  assert.equal(c.run(59), 'degraded');
  assert.equal(c.run(1), 'healthy');
});

test('a pause during the 60 seconds starts them again', () => {
  const c = create();
  c.run(30); c.end(); c.wait(5);
  c.run(50); c.wait(6);
  assert.equal(c.run(50), 'degraded');
  assert.equal(c.run(11), 'healthy');
});

test('three drops in ten minutes: unstable, also while the data is good', () => {
  const c = create();
  for (let i = 0; i < 2; i += 1) { c.run(70); c.end(); c.wait(3); }
  assert.equal(c.run(70), 'healthy');
  c.end();
  assert.equal(c.state(), 'offline', 'offline is shown first');
  c.wait(3);
  assert.equal(c.run(70), 'unstable');
  assert.equal(c.run(500), 'healthy', 'the first drops are more than ten minutes ago');
});

test('tries that never got data are not drops', () => {
  const c = create();
  c.run(70); c.end();
  for (let i = 0; i < 8; i += 1) { c.wait(40); c.end(false); }
  assert.equal(c.state(), 'offline');
  assert.equal(c.run(61), 'healthy');
});

test('half the usual speed for 30 seconds: degraded, and a lasting change becomes usual', () => {
  const c = create();
  c.run(120, 25);
  assert.equal(c.run(20, 10), 'healthy');
  assert.equal(c.run(12, 10), 'degraded');
  assert.equal(c.run(600, 10), 'healthy');
  assert.equal(c.run(60, 8), 'healthy', 'a small change is fine');
});
