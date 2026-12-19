/** The text of a table. Excel saves UTF-8, UTF-16, or the old Hebrew code page of Windows, depending on the chosen format. */
export function decodeTable(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1255').decode(bytes);
  }
}
