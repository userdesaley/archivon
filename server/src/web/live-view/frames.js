/** One connection carries everything of a window. Each part: kind (1 byte), number of the stream (4), length (4), content. */
export const HEAD = 9;
export const NEWS = 0;
export const VIDEO = 1;

export function frame(kind, stream, content) {
  const f = Buffer.allocUnsafe(HEAD + content.length);
  f[0] = kind;
  f.writeUInt32BE(stream, 1);
  f.writeUInt32BE(content.length, 5);
  content.copy(f, HEAD);
  return f;
}
export const news = (value) => frame(NEWS, 0, Buffer.from(JSON.stringify(value)));
