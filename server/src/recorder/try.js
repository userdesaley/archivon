import { spawn } from 'node:child_process';
import { hasAddress } from './camera.js';
import { isUrlType } from '../shared/camera-address.js';
import { causeOf } from './ffmpeg.js';
import { feedFor, folderFor, inputArgs, ownAddress, secretFits } from './input.js';

const VIDEO = /Stream #0:\d+.*?: Video: (\w+).*?, (\d{2,5})x(\d{2,5})/;

/**
 * Receives from a camera for a few seconds and tells what comes. Nothing is written to the disk.
 * Returns {ok: true, codec, width, height, fps, mbps, audio} or {ok: false, cause}.
 * `signal` ends it early; it always ends within `limitMs`, and FFmpeg with it.
 */
export async function tryCamera(ffmpeg, source, { secret = null, authorities, seconds = 4, studyS = 10, limitMs = 25_000, signal } = {}) {
  const asked = isUrlType(source.protocol);
  if (asked && !secretFits(source, secret)) return { ok: false, cause: 'password-missing' };
  const own = ownAddress(source);
  if (own && !hasAddress(own)) return { ok: false, cause: 'network-card' };
  const child = spawn(ffmpeg, [
    '-hide_banner', '-nostats', '-loglevel', 'info', '-progress', 'pipe:2', ...inputArgs(source, studyS),
    '-map', '0:v:0', '-c', 'copy', '-t', String(seconds), '-f', 'mpegts', 'pipe:1',
  ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', ...(asked ? ['pipe'] : [])], cwd: folderFor(source, authorities) });
  if (asked) { child.stdio[3].on('error', () => {}); child.stdio[3].end(feedFor(source, secret, { studyS, authorities })); }
  const kill = () => child.kill('SIGKILL');
  signal?.addEventListener('abort', kill);
  const limit = setTimeout(kill, limitMs);
  let text = '';
  let bytes = 0;
  child.stdout.on('data', (d) => { bytes += d.length; });
  child.stderr.setEncoding('utf8').on('data', (d) => { text = (text + d).slice(-60_000); });
  await new Promise((resolve) => { child.on('error', resolve); child.on('close', resolve); });
  clearTimeout(limit);
  signal?.removeEventListener('abort', kill);

  const last = (name) => Number([...text.matchAll(new RegExp(`^${name}=(\\d+)`, 'gm'))].at(-1)?.[1] ?? 0);
  const frames = last('frame');
  const video = text.match(VIDEO);
  const cause = causeOf(text, { answers: asked && (!frames || /not on whitelist/.test(text)) });
  if (cause === 'codec') return { ok: false, cause, codec: text.match(/Codec \((\w+)\) not on whitelist/)[1] };
  if (!frames || !video) return { ok: false, cause: cause ?? (text.includes('Audio:') && !text.includes('Video:') ? 'no-video' : 'no-data') };
  const outS = last('out_time_us') / 1e6;
  const said = Number(text.match(/Video:.*?, ([\d.]+) fps/)?.[1]);
  return {
    ok: true, codec: video[1], width: Number(video[2]), height: Number(video[3]),
    fps: said || (outS ? frames / outS : null), mbps: outS ? (bytes * 8) / outS / 1e6 : null, audio: text.match(/Stream #0:\d+.*?: Audio: (\w+)/)?.[1] ?? null,
  };
}
