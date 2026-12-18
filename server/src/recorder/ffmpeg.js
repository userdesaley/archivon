import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { PRESETS } from './sources.js';

const run = promisify(execFile);
// The recorder depends on these. Older versions of FFmpeg lack some of them.
const NEEDED = { 'protocol=udp': ['timeout', 'localaddr', 'overrun_nonfatal'], 'muxer=segment': ['segment_atclocktime', 'segment_list', 'strftime', 'reset_timestamps'] };

/** Finds FFmpeg and checks that it can do what the recorder needs. */
export async function findFfmpeg(dir) {
  const places = dir ? [path.resolve(dir)] : (process.env.PATH ?? '').split(path.delimiter).filter((p) => path.isAbsolute(p));
  const file = places.map((p) => path.join(p, 'ffmpeg.exe')).find((f) => existsSync(f));
  if (!file) throw new Error(dir ? `ffmpeg.exe is not in ${dir}` : 'ffmpeg.exe is in none of the folders of PATH');
  const ask = async (...args) => (await run(file, ['-hide_banner', ...args], { windowsHide: true, timeout: 15_000, maxBuffer: 1 << 24 })).stdout;
  const [version, ...help] = await Promise.all([ask('-version'), ...Object.keys(NEEDED).map((topic) => ask('-h', topic))]);
  const missing = Object.entries(NEEDED).flatMap(([topic, names], i) => names.filter((n) => !new RegExp(`^\\s*-${n}\\s`, 'm').test(help[i])).map((n) => `${n} (${topic})`));
  if (missing.length) throw new Error(`this FFmpeg is too old or incomplete, it lacks: ${missing.join(', ')}`);
  return { file, version: version.split(/\r?\n/)[0] };
}

/** The address of the network card a source needs, or null when Windows may choose. */
export const ownAddress = (s) => (s.protocol === 'udp-unicast' ? s.address : s.networkCard ?? null);

/**
 * The complete list of arguments for one source. Nothing in it is free text from the camera file:
 * every value was checked, and it is passed as a list, never through a shell.
 */
export function buildArgs(source, { runDir, segmentS, studyS }) {
  const own = ownAddress(source);
  const micro = (s) => String(Math.round(s * 1e6));
  return [
    '-hide_banner', '-nostats', '-loglevel', 'level+warning', '-stats_period', '1', '-progress', 'pipe:1',
    // How long FFmpeg may study a new stream. It must see one keyframe. The pictures from that time are kept.
    '-analyzeduration', micro(studyS), '-probesize', '50000000',
    '-timeout', micro(PRESETS[source.preset].limitS),            // without this FFmpeg waits forever on a silent camera
    ...(own ? ['-localaddr', own] : []),
    '-buffer_size', '2097152', '-overrun_nonfatal', '1',
    '-i', `udp://${source.address}:${source.port}`,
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
/** What a person should know about why FFmpeg ended, or null. */
export const causeOf = (messages) => CAUSES.find(([re]) => re.test(messages))?.[1] ?? null;
