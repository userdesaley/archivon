import path from 'node:path';
import { isUrlType, originOf, readAddress } from '../shared/camera-address.js';

/** Time without data after which FFmpeg gives up and the camera is tried again. */
export const PRESETS = { lan: { limitS: 5 }, wan: { limitS: 15 } };

/** HLS comes in pieces of several seconds, so silence means something only after a while. */
export const inPieces = (source) => source.protocol === 'hls';
export const limitOf = (source) => Math.max(PRESETS[source.preset].limitS, inPieces(source) ? 15 : 0);

/** The address of the network card a source needs, or null when Windows may choose. */
export const ownAddress = (s) => (s.protocol === 'udp-unicast' ? s.address : s.networkCard ?? null);

// What FFmpeg may use for each type. Files of this computer are never among them, whatever a camera sends.
const ALLOWED = {
  rtsp: { protocols: 'rtsp,rtp,tcp,udp', formats: 'rtsp,sdp,rtp' },
  http: { protocols: 'http,https,tls,tcp', formats: 'mpegts' },
  hls: { protocols: 'http,https,tls,tcp,crypto', formats: 'hls,mpegts,mov,aac' },
  rtmp: { protocols: 'rtmp,tcp', formats: 'flv,live_flv' },
};
// Other video is refused, because browsers can't play it. The list needs the sounds too, or they would be refused with it.
const CODECS = 'h264,hevc,aac,aac_fixed,aac_latm,mp2,mp2float,mp3,mp3float,ac3,eac3,opus,libopus,pcm_mulaw,pcm_alaw,pcm_s16be,pcm_s16le,g722,g726,g726le,amrnb,amrwb,speex,nellymoser';

const micro = (s) => String(Math.round(s * 1e6));

/** How FFmpeg receives one source. The address of a camera that is asked is not in here: see `feedFor`. */
export function inputArgs(source, studyS) {
  if (isUrlType(source.protocol)) {
    // "async:" in front, because FFmpeg stops listening for "q" when an input is called "pipe:".
    return ['-protocol_whitelist', `async,pipe,${ALLOWED[source.protocol].protocols}`, '-codec_whitelist', CODECS, '-safe', '0', '-f', 'concat', '-i', 'async:pipe:3'];
  }
  const own = ownAddress(source);
  return [
    // How long FFmpeg may study a new stream. It must see one keyframe. The pictures from that time are kept.
    '-analyzeduration', micro(studyS), '-probesize', '50000000',
    '-timeout', micro(limitOf(source)),                          // without this FFmpeg waits forever on a silent camera
    ...(own ? ['-localaddr', own] : []),
    '-buffer_size', '2097152', '-overrun_nonfatal', '1',
    '-i', `udp://${source.address}:${source.port}`,
  ];
}

const escape = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);

/** Is the password there that this camera needs, and was it given for this address? */
export const secretFits = (source, secret) => (source.user === undefined && !source.secretEnd) || secret?.origin === originOf(source.url);

/**
 * The address with name and password, which FFmpeg gets through a private channel. In its command line every program
 * of this computer could read it. null for a camera that sends by itself.
 */
export function feedFor(source, secret, { studyS, authorities }) {
  if (!isUrlType(source.protocol)) return null;
  const { scheme, host, port, end } = readAddress(source.url);
  const login = source.user === undefined ? '' : `${escape(source.user)}:${escape(secret.password ?? '')}@`;
  const url = `${scheme}://${login}${host}${port ? `:${port}` : ''}${source.secretEnd ? secret.end : end}`;
  const limit = micro(limitOf(source));
  const options = {
    analyzeduration: micro(studyS), probesize: '50000000', format_whitelist: ALLOWED[source.protocol].formats,
    ...(source.protocol === 'rtsp' ? { rtsp_transport: source.transport, timeout: limit } : { rw_timeout: limit }),
    ...(scheme === 'https' ? (source.anyCertificate ? { tls_verify: '0' } : { tls_verify: '1', ca_file: path.basename(authorities) }) : {}),
  };
  return `ffconcat version 1.0\nfile '${url}'\n${Object.entries(options).map(([k, v]) => `option ${k} ${v}\n`).join('')}`;
}

/**
 * The folder in which FFmpeg starts. Its certificate part can't open a path with Hebrew letters, so it gets the list by
 * its short name. Everything else has complete paths.
 */
export const folderFor = (source, authorities) => (authorities && source.url?.startsWith('https:') ? path.dirname(authorities) : undefined);

/** Everything that must not appear in a log, in the forms in which FFmpeg may write it. */
export function secretWords(source, secret) {
  if (!secret) return [];
  const { password, end } = secret;
  return [...(password ? [password, escape(password), encodeURIComponent(password), Buffer.from(`${source.user}:${password}`).toString('base64')] : []), ...(end ? [end, end.replace(/^\//, '')] : [])].filter((w) => w.length > 2);
}
