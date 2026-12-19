import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { findProgram } from '../shared/programs.js';
import { inputArgs } from './input.js';

const run = promisify(execFile);
// The recorder depends on these. Older versions of FFmpeg lack some of them.
const NEEDED = { 'protocol=udp': ['timeout', 'localaddr', 'overrun_nonfatal'], 'muxer=segment': ['segment_atclocktime', 'segment_list', 'strftime', 'reset_timestamps'] };

/** Finds FFmpeg and checks that it can do what the recorder needs. */
export async function findFfmpeg(dir) {
  const file = findProgram(dir, 'ffmpeg.exe');
  const ask = async (...args) => (await run(file, ['-hide_banner', ...args], { windowsHide: true, timeout: 15_000, maxBuffer: 1 << 24 })).stdout;
  const [version, ...help] = await Promise.all([ask('-version'), ...Object.keys(NEEDED).map((topic) => ask('-h', topic))]);
  const missing = Object.entries(NEEDED).flatMap(([topic, names], i) => names.filter((n) => !new RegExp(`^\\s*-${n}\\s`, 'm').test(help[i])).map((n) => `${n} (${topic})`));
  if (missing.length) throw new Error(`this FFmpeg is too old or incomplete, it lacks: ${missing.join(', ')}`);
  const [protocols, formats] = (await Promise.all([ask('-protocols'), ask('-demuxers')])).map((t) => new Set(t.split(/[\s,]+/)));
  const has = (type, p, f) => (['async', 'pipe', ...p].every((x) => protocols.has(x)) && ['concat', ...f].every((x) => formats.has(x)) ? [type] : []);
  // A small FFmpeg may lack some types. The other cameras are recorded all the same.
  const types = ['udp-multicast', 'udp-unicast', ...has('rtsp', ['tcp', 'udp', 'rtp'], ['rtsp']), ...has('http', ['http', 'tcp'], ['mpegts']), ...has('hls', ['http', 'tcp'], ['hls']), ...has('rtmp', ['rtmp'], ['flv'])];
  return { file, version: version.split(/\r?\n/)[0], types };
}

/**
 * The complete list of arguments for one source. Nothing in it is free text from the camera file:
 * every value was checked, and it is passed as a list, never through a shell.
 * The address of a camera that is asked is not in it either, because of its password.
 */
export function buildArgs(source, { runDir, segmentS, studyS }) {
  return [
    '-hide_banner', '-nostats', '-loglevel', 'level+warning', '-stats_period', '1', '-progress', 'pipe:1',
    ...inputArgs(source, studyS),
    '-map', '0:v:0', '-c:v', 'copy',
    // Cameras often send sound that browsers can't play, so it always becomes AAC.
    ...(source.audio ? ['-map', '0:a:0?', '-c:a', 'aac', '-b:a', '64k'] : ['-an']),
    '-f', 'segment', '-segment_format', 'mpegts', '-segment_time', String(segmentS), '-segment_atclocktime', '1',
    '-reset_timestamps', '1', '-strftime', '1',
    // Write every picture at once. FFmpeg otherwise collects 256 KB first, which is many seconds of a slow camera,
    // and all of it is lost when FFmpeg is killed.
    '-segment_format_options', 'flush_packets=1',
    '-segment_list', 'pipe:1', '-segment_list_type', 'csv', '-segment_list_flags', 'live',
    // The name is a time pattern, so a percent sign in the folder must be doubled.
    path.join(runDir.replaceAll('%', '%%'), '%Y%m%dT%H%M%S.ts'),
  ];
}

const CAUSES = [
  [/-10048|already in use/i, 'port-in-use'],
  [/-10049|cannot assign requested address/i, 'network-card'],
  [/no space left/i, 'disk-full'],
  [/matches no streams/i, 'no-video'],
  [/codec parameters|dimensions not set|unspecified size/i, 'no-keyframe'],
];
// What the server of a camera answered. It explains an ending only when no picture had come yet.
const ANSWERS = [
  [/Codec \((?:mjpeg|mpeg1video|mpeg2video|mpeg4|msmpeg4\w*|h263\w*|vp[89]|av1|libdav1d|libaom\S*|theora|jpeg2000|vvc|flv1?|svq\d)\) not on whitelist/i, 'codec'],
  [/401 unauthorized|403 forbidden|authorization failed|access denied|authmod=|\bauthfail/i, 'login'],
  [/\b453 |\b503 service/i, 'camera-full'],
  [/404 not found|StreamNotFound|\b454 /i, 'not-found'],
  // The FFmpeg that comes with Archivon lets Windows check, and gives only its number: unknown authority, ended, wrong
  // name, revoked, or nobody who says whether it was revoked.
  [/certificate|\(0x(?:80090322|80090325|80090327|80090328|8009201[0-4]|800b01[0-9a-f]{2})\)/i, 'certificate'],
];
/** What a person should know about why FFmpeg ended, or null. */
export const causeOf = (messages, { answers = false } = {}) => [...(answers ? ANSWERS : []), ...CAUSES].find(([re]) => re.test(messages))?.[1] ?? null;
