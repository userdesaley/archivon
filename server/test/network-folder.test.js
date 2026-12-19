import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Connection, reasonOf, signIn } from '../src/mover/connect.js';
import { parseLocations } from '../src/mover/locations.js';
import { cleanPath, shareOf } from '../src/shared/network-path.js';

const NAS = '\\\\nas.example.test\\video'; // clean-ok: made-up
const secret = { origin: NAS, password: 'made-up only' }; // clean-ok: made-up

test('a pasted path is cleaned, and the shared folder is found in it', () => {
  assert.equal(cleanPath(`\u202A${NAS}\\a\u200F `), `${NAS}\\a`); // clean-ok: made-up
  assert.equal(cleanPath('video (\\\\nas.example.test)'), NAS); // clean-ok: made-up
  assert.equal(cleanPath('"D:\\My recordings"'), 'D:\\My recordings');
  assert.deepEqual([shareOf(`${NAS.toUpperCase()}\\a\\b`), shareOf('D:\\a'), shareOf('\\\\nas')], [NAS, null, null]);
});

test('only a network folder has a user', () => {
  const list = (root, login) => parseLocations(JSON.stringify([{ id: '00000000-0000-4000-8000-00000000000a', name: 'x', root, login, default: true }]), 'C:\\work');
  assert.equal(list(NAS, 'ORG\\dana')[0].login, 'ORG\\dana');
  assert.throws(() => list('D:\\a', 'dana'), /only a network folder/);
  assert.throws(() => list(NAS, 'a"b'), /login/);
});

test('after a wrong password it waits, so that the server does not lock the account', async () => {
  const asked = [];
  const answers = [53, 1326, 0];
  const c = new Connection({ root: `${NAS}\\a`, login: 'dana', secret, attempt: async (x) => { asked.push(x); return answers.shift(); } });
  const t0 = 1e12;
  await assert.rejects(c.open(t0), { state: 'unreachable' });
  await assert.rejects(c.open(t0 + 1000), { state: 'login-wrong' });
  await assert.rejects(c.open(t0 + 60_000), { state: 'login-wrong' });
  assert.equal(asked.length, 2, 'an unreachable server is asked again at once, a wrong password is not');
  await c.open(t0 + 302_000);
  assert.deepEqual(asked.at(-1), { share: NAS, user: 'dana', password: secret.password });
});

test('a password goes only to the shared folder it was given for, and without a user nothing is asked', async () => {
  const attempt = async () => assert.fail('it was asked');
  await assert.rejects(new Connection({ root: '\\\\other.example.test\\video', login: 'dana', secret, attempt }).open(), { state: 'login-missing' }); // clean-ok: made-up
  await new Connection({ root: NAS, secret: null, attempt }).open();
  await new Connection({ root: 'D:\\a', login: 'dana', secret, attempt }).open();
});

test('the answers of Windows become reasons', () => {
  assert.deepEqual([0, 1326, 5, 1272, 1219, 53, 67].map(reasonOf), [null, 'login-wrong', 'login-refused', 'login-refused', 'login-other', 'unreachable', 'unreachable']);
});

test('the real program asks Windows, also with Hebrew and special signs', async () => {
  const code = await signIn({ share: '\\\\localhost\\archivon-not-there', user: 'archivon-no-such-user-שלום', password: 'made-up "x" & %PATH%' }); // clean-ok: made-up
  assert.ok(code > 0 && code !== 1460, String(code));
  assert.notEqual(reasonOf(code), null);
});
