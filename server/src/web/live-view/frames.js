/**
 * One connection carries everything of a window. Each part: kind (1 byte), number of the stream (4), length (4), time of
 * the newest picture in the clock of the stream (8), content.
 */
export const HEAD = 17;
export const NEWS = 0;
export const VIDEO = 1;

export function frame(kind, stream, content, time = 0) {
  const f = Buffer.allocUnsafe(HEAD + content.length);
  f[0] = kind;
  f.writeUInt32BE(stream, 1);
  f.writeUInt32BE(content.length, 5);
  f.writeDoubleBE(time, 9);
  content.copy(f, HEAD);
  return f;
}
export const news = (value) => frame(NEWS, 0, Buffer.from(JSON.stringify(value)));
