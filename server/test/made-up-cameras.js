// Cameras that answer when they are asked: RTSP, HTTP, HLS and RTMP. They listen on this computer only.
import { spawn } from 'node:child_process';
import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { cleanup, freePort, waitFor } from './helpers.js';

// RTSP cameras use this for their login (RFC 2617), so the made-up ones must too.
const md5 = (s) => createHash('md5').update(s).digest('hex');
const escape = (s) => encodeURIComponent(s).replace(/'/g, '%27');

/** An FFmpeg that plays the video again and again in real time. */
function play(video, args, stdio = 'ignore') {
  const child = spawn('ffmpeg', ['-loglevel', 'error', '-re', '-stream_loop', '-1', '-i', video, ...args], { windowsHide: true, stdio });
  child.ended = once(child, 'exit');
  child.on('error', () => {});
  return child;
}
const stopAll = async (children) => { for (const c of children) c.kill('SIGKILL'); await Promise.all([...children].map((c) => c.ended)); children.clear(); };
const listen = (server, port = 0) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve(server.address().port)); });

/**
 * An RTSP camera with Digest login. `camera.mode`: ok, silent (no answers), stall (no pictures), or an answer such as "453 Not Enough Bandwidth".
 * `sound`: codec of the sound, such as pcm_mulaw.
 */
export async function rtspCamera(t, video, { user, password, sound } = {}) {
  const camera = { mode: 'ok', asked: 0, refused: 0, sessions: new Set(), transports: [] };
  const children = new Set();
  const inputs = [];
  async function source(kind, args) {
    const socket = dgram.createSocket('udp4');
    await new Promise((resolve) => { socket.bind(0, '127.0.0.1', resolve); });
    const child = play(video, [...args, '-f', 'rtp', `rtp://127.0.0.1:${socket.address().port}?pkt_size=1200`], ['ignore', 'pipe', 'ignore']);
    children.add(child);
    let text = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { text += d.replaceAll('\r', ''); });
    await waitFor('the description', () => /\nm=[^]*\n\n/.test(text), 20_000);
    const track = inputs.length;
    inputs.push(socket);
    socket.on('message', (packet) => {
      camera.t0 ??= Date.now();                                  // when the first picture of the film was sent
      if (camera.mode === 'stall') return;
      for (const s of camera.sessions) s.send(track, packet);
    });
    return `${text.slice(text.indexOf('m=')).replace(/^m=(\w+) \d+/, 'm=$1 0').trim()}\r\na=control:track${track}\r\n`;
  }
  const tracks = [await source('video', ['-map', '0:v:0', '-c:v', 'copy', '-an'])];
  if (sound) tracks.push(await source('audio', ['-map', '0:a:0', '-vn', '-c:a', sound, '-ar', '8000', '-ac', '1']));
  const sdp = `v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=x\r\nc=IN IP4 0.0.0.0\r\nt=0 0\r\n${tracks.join('')}`.replace(/\r?\n/g, '\r\n');

  const sockets = new Set();
  const server = net.createServer((socket) => {
    const id = randomBytes(4).toString('hex');
    const nonce = randomBytes(8).toString('hex');
    const ways = [];
    const session = { send(track, packet) {
      const way = ways[track];
      if (!way) return;
      if (way.channel !== undefined) { const head = Buffer.from([0x24, way.channel, 0, 0]); head.writeUInt16BE(packet.length, 2); socket.write(Buffer.concat([head, packet])); } else way.from.send(packet, way.port, '127.0.0.1', () => {});
    } };
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => { sockets.delete(socket); camera.sessions.delete(session); for (const w of ways) w?.from?.close(); });
    let rest = Buffer.alloc(0);
    socket.on('data', (d) => {
      rest = Buffer.concat([rest, d]);
      for (;;) {
        if (rest[0] === 0x24) { if (rest.length < 4 || rest.length < 4 + rest.readUInt16BE(2)) return; rest = rest.subarray(4 + rest.readUInt16BE(2)); continue; }
        const end = rest.indexOf('\r\n\r\n');
        if (end < 0) return;
        const request = rest.subarray(0, end).toString();
        rest = rest.subarray(end + 4);
        answer(request).catch(() => {});
      }
    });
    async function answer(request) {
      const [method, url] = request.split(' ');
      const header = (name) => request.match(new RegExp(`^${name}: *(.*)$`, 'im'))?.[1].trim();
      const say = (status, more = [], body = '') => socket.write(`RTSP/1.0 ${status}\r\nCSeq: ${header('CSeq')}\r\n${more.map((m) => `${m}\r\n`).join('')}${body ? `Content-Length: ${body.length}\r\n` : ''}\r\n${body}`);
      camera.asked += 1;
      if (camera.mode === 'silent') return;
      if (method === 'OPTIONS') { say('200 OK', ['Public: OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN, GET_PARAMETER']); return; }
      if (user !== undefined) {
        const said = Object.fromEntries([...(header('Authorization') ?? '').matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
        const right = md5(`${md5(`${user}:made-up:${password}`)}:${nonce}:${md5(`${method}:${said.uri}`)}`);
        if (said.username !== user || said.response !== right) { if (said.response) camera.refused += 1; say('401 Unauthorized', [`WWW-Authenticate: Digest realm="made-up", nonce="${nonce}"`]); return; }
      }
      if (!['ok', 'stall'].includes(camera.mode)) { say(camera.mode); return; }
      if (method === 'DESCRIBE') say('200 OK', ['Content-Type: application/sdp', `Content-Base: ${url}/`], sdp);
      else if (method === 'SETUP') {
        const track = Number(url.match(/track(\d)$/)[1]);
        const transport = header('Transport');
        camera.transports.push(/TCP/.test(transport) ? 'tcp' : 'udp');
        if (/TCP/.test(transport)) {
          ways[track] = { channel: Number(transport.match(/interleaved=(\d+)/)[1]) };
          say('200 OK', [`Transport: ${transport}`, `Session: ${id}`]);
        } else {
          const from = dgram.createSocket('udp4');
          await new Promise((resolve) => { from.bind(0, '127.0.0.1', resolve); });
          ways[track] = { from, port: Number(transport.match(/client_port=(\d+)/)[1]) };
          say('200 OK', [`Transport: RTP/AVP/UDP;unicast;client_port=${ways[track].port}-${ways[track].port + 1};server_port=${from.address().port}-${from.address().port + 1}`, `Session: ${id}`]);
        }
      } else if (method === 'PLAY') { say('200 OK', [`Session: ${id}`, 'Range: npt=0.000-']); camera.sessions.add(session); } else say('200 OK', [`Session: ${id}`]);
    }
  });
  const port = await listen(server);
  camera.url = `rtsp://127.0.0.1:${port}/live`;
  camera.drop = () => { for (const s of sockets) s.destroy(); };
  camera.away = async () => { camera.drop(); await new Promise((resolve) => { server.close(resolve); }); };
  camera.back = () => listen(server, port);
  camera.close = async () => { camera.drop(); server.close(); for (const s of inputs) s.close(); await stopAll(children); };
  cleanup(t, camera.close);
  return camera;
}

/**
 * A camera with MPEG-TS at /live.ts and HLS at /live/index.m3u8, with Basic login when there is a user.
 * `mode`: ok, silent, stall, rubbish, or an HTTP status such as 404. `tls`: {key, cert} for HTTPS.
 */
export async function webCamera(t, video, { user, password, tls, hls = false, hlsS = 2 } = {}) {
  const camera = { mode: 'ok', asked: 0, refused: 0, playlist: null };
  const children = new Set();
  const dir = mkdtempSync(path.join(path.dirname(video), 'hls-'));
  if (hls) children.add(play(video, ['-c', 'copy', '-f', 'hls', '-hls_time', String(hlsS), '-hls_list_size', '6', '-hls_flags', 'delete_segments+program_date_time', path.join(dir, 'index.m3u8')]));
  const answer = (req, res) => {
    camera.asked += 1;
    const said = req.headers.authorization;
    if (user !== undefined && said !== `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`) { if (said) camera.refused += 1; res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="made-up"' }); res.end(); return; }
    if (camera.mode === 'silent') return;
    if (camera.forwardTo) { res.writeHead(302, { Location: camera.forwardTo }); res.end(); return; }
    if (Number.isInteger(camera.mode)) { res.writeHead(camera.mode); res.end(); return; }
    const { pathname } = new URL(req.url, 'http://x');
    if (camera.mode === 'rubbish') { res.writeHead(200); const timer = setInterval(() => res.write(randomBytes(20_000)), 50); res.on('close', () => clearInterval(timer)); return; }
    if (pathname === '/live.ts') {
      const child = play(video, ['-c', 'copy', '-f', 'mpegts', 'pipe:1'], ['ignore', 'pipe', 'ignore']);
      children.add(child);
      child.stdout.once('data', () => { camera.streamT0 = Date.now(); });
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      child.stdout.on('data', (d) => { if (camera.mode === 'ok') res.write(d); });
      const end = () => { child.kill('SIGKILL'); children.delete(child); };
      res.on('close', end);
      return;
    }
    if (camera.playlist && pathname.endsWith('.m3u8')) { res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }); res.end(camera.playlist); return; }
    try { const data = readFileSync(path.join(dir, path.basename(pathname))); res.writeHead(200); res.end(data); } catch { res.writeHead(404); res.end(); }
  };
  const server = tls ? https.createServer(tls, answer) : http.createServer(answer);
  server.on('tlsClientError', () => {});
  const port = await listen(server);
  const base = `${tls ? 'https' : 'http'}://${tls?.host ?? '127.0.0.1'}:${port}`;
  camera.url = `${base}/live.ts`;
  camera.playlistUrl = `${base}/live/index.m3u8`;
  camera.drop = () => server.closeAllConnections();
  camera.away = async () => { const gone = new Promise((resolve) => { server.close(resolve); }); camera.drop(); await gone; };
  camera.back = () => listen(server, port);
  if (hls) await waitFor('the playlist', () => { try { const text = readFileSync(path.join(dir, 'index.m3u8'), 'utf8'); camera.hlsT0 ??= Date.parse(text.match(/DATE-TIME:(\S+)/)[1]); return text.split('#EXTINF').length > 3; } catch { return false; } });
  camera.close = async () => { camera.drop(); server.close(); await stopAll(children); };
  cleanup(t, camera.close);
  return camera;
}

/** An RTMP address from which one program at a time can fetch. It is there again after that one has left. */
export async function rtmpCamera(t, video) {
  const port = await freePort();
  const camera = { url: `rtmp://127.0.0.1:${port}/live/gate`, on: true, child: null };
  const run = async () => {
    while (camera.on) {
      // What piled up before somebody came is sent at once, so only the newest figure tells the truth.
      camera.child = play(video, ['-stats_period', '0.1', '-progress', 'pipe:1', '-c', 'copy', '-f', 'flv', '-listen', '1', camera.url], ['ignore', 'pipe', 'ignore']);
      camera.child.stdout.setEncoding('utf8').on('data', (d) => { const us = Number(d.match(/out_time_us=(\d+)/)?.[1]); if (us) camera.t0 = Date.now() - us / 1000; });
      await camera.child.ended;
      await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
  };
  let loop = run();
  camera.away = async () => { camera.on = false; camera.child?.kill('SIGKILL'); await loop; };
  camera.back = () => { camera.on = true; loop = run(); };
  camera.close = camera.away;
  cleanup(t, camera.close);
  return camera;
}

/** An address with the name and password in it, as people paste it. */
export const withLogin = (url, user, password) => url.replace('://', `://${escape(user)}:${escape(password)}@`);

// --- certificates for HTTPS, made here so that no key has to be kept in the project

const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  const n = body.length;
  return Buffer.concat([Buffer.from(n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]), body]);
};
const sequence = (...parts) => tlv(0x30, ...parts);
const oid = (text) => {
  const [a, b, ...rest] = text.split('.').map(Number);
  return tlv(0x06, Buffer.from([a * 40 + b, ...rest.flatMap((n) => { const out = [n & 127]; for (let x = n >> 7; x > 0; x >>= 7) out.unshift((x & 127) | 128); return out; })]));
};
const nameOf = (text) => sequence(tlv(0x31, sequence(oid('2.5.4.3'), tlv(0x0c, Buffer.from(text))))); // clean-ok: numbers of certificate fields, no addresses
const time = (ms) => tlv(0x17, Buffer.from(`${new Date(ms).toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));
const pem = (der) => `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/(.{64})/g, '$1\n').trim()}\n-----END CERTIFICATE-----\n`; // clean-ok: only the frame of a certificate

/** {key, cert, host} for a server, signed by `by` or by itself. `by` null and `ca` true: a certificate authority. */
export function certificate({ host = 'localhost', by = null, ca = false, days = [-1, 30] } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-384' });
  const DAY = 86_400_000;
  const algorithm = sequence(oid('1.2.840.10045.4.3.3'));
  const subject = ca ? 'made-up authority' : host;
  const extension = (id, value) => sequence(oid(id), tlv(0x01, Buffer.from([255])), tlv(0x04, value));
  const extensions = ca ? [extension('2.5.29.19', sequence(tlv(0x01, Buffer.from([255])))), extension('2.5.29.15', tlv(0x03, Buffer.from([1, 0x06])))] // clean-ok: numbers of certificate fields, no addresses
    : [extension('2.5.29.17', sequence(tlv(0x82, Buffer.from(host))))]; // clean-ok: numbers of certificate fields, no addresses
  const body = sequence(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))), tlv(0x02, Buffer.concat([Buffer.from([1]), randomBytes(8)])), algorithm, nameOf(by?.subject ?? subject),
    sequence(time(Date.now() + days[0] * DAY), time(Date.now() + days[1] * DAY)), nameOf(subject), publicKey.export({ type: 'spki', format: 'der' }), tlv(0xa3, sequence(...extensions)),
  );
  const signature = createSign('sha384').update(body).sign(by?.privateKey ?? privateKey);
  const cert = pem(sequence(body, algorithm, tlv(0x03, Buffer.from([0]), signature)));
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert, host, subject, privateKey };
}
