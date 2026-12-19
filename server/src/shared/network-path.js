// Also used by the interface.

/**
 * Cleans a path that somebody typed or pasted: Windows in Hebrew puts invisible signs for the direction around paths,
 * and the Explorer shows "archives (\\server)" for \\server\archives. clean-ok: made-up
 */
export function cleanPath(text) {
  const p = String(text).replace(/[\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').trim().replace(/^"|"$/g, '').trim();
  const m = p.match(/^([^()\\]+?)\s*\(\s*(\\\\[^()\\]+)\s*\)$/);
  return m ? `${m[2]}\\${m[1].trim()}` : p;
}

/** \\server\share\a -> \\server\share in small letters, or null for a folder of this computer. clean-ok: made-up */
export function shareOf(root) {
  const m = String(root).match(/^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)/);
  return m ? `\\\\${m[1]}\\${m[2]}`.toLowerCase() : null;
}
