import assert from 'node:assert/strict';
import test from 'node:test';
import { Gate } from '../src/recorder/gate.js';
import { LineLog } from '../src/recorder/line-log.js';

function create() {
  const out = [];
  const write = (a, b) => out.push(b ?? a);
  return { out, lines: new LineLog({ warn: write, error: write }) };
}

test('repeated messages are written once and then counted', () => {
  const { out, lines } = create();
  for (let i = 0; i < 500; i += 1) lines.write(`[h264 @ 0000020${i + 1000000}] [error] error while decoding MB ${i} 7\r\n`);
  lines.write('[error] something else\n');
  assert.deepEqual(out, ['[h264] [error] error while decoding MB 0 7', '[error] something else']);
  lines.close();
  assert.equal(out.length, 3);
  assert.match(out[2], /^repeated: /);
});

test('messages from before the first keyframe are left out, real ones are not', () => {
  const { out, lines } = create();
  lines.forget();
  lines.write('[h264 @ 000002086b2d0] [error] non-existing PPS 0 referenced\n[error] bind failed: Error number -10048 occurred\n');
  lines.joining = false;
  lines.write('[h264 @ 000002086b2d0] [error] non-existing PPS 0 referenced\n');
  assert.equal(out.length, 2);
  assert.match(lines.tail(), /-10048/);
  lines.close();
});

test('lines that arrive in pieces are put together', () => {
  const { out, lines } = create();
  lines.write('[error] one'); lines.write(' line\n[error] last');
  assert.deepEqual(out, ['[error] one line']);
  lines.close();
  assert.deepEqual(out, ['[error] one line', '[error] last']);
});

test('only a few cameras start at once, and a place comes back by itself', async () => {
  const gate = new Gate(2, 150);
  const order = [];
  const leaves = await Promise.all([gate.enter(), gate.enter()]);
  const third = gate.enter().then(() => order.push('third'));
  const fourth = gate.enter().then(() => order.push('fourth'));
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  assert.deepEqual(order, []);
  leaves[0](); leaves[0]();
  await third;
  assert.deepEqual(order, ['third'], 'giving a place back twice counts once');
  await fourth;
});
