// Checks a folder for things that must not reach a public repository.
// Usage: node scripts/check-clean.mjs [folder] [--staged]
// Prints file, line and rule. Never prints the value it found.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const staged = args.includes('--staged');
const unknown = args.filter((a) => a.startsWith('--') && a !== '--staged');
const root = path.resolve(args.find((a) => !a.startsWith('--')) ?? '.');
const fail = (msg) => { console.error(`Check could not run: ${msg}`); process.exit(2); };
if (unknown.length) fail(`unknown option ${unknown[0]}`);
if (!existsSync(root) || !lstatSync(root).isDirectory()) fail(`not a folder: ${root}`);

const MAX_TEXT = 5 * 1024 * 1024;
const LARGE = 2 * 1024 * 1024;

const FORBIDDEN = [
  [/(^|\/)node_modules\//, 'installed packages'],
  [/(^|\/)\.env(\.(?!example$)[^/]*)?$/, 'environment file'],
  [/(^|\/)(app|config|streams|users|login_attempts|restart_cooldown)\.json$/, 'real settings or user data'],
  [/(^|\/)(password|passwords|credentials|secrets?)\.(txt|json|ya?ml)$/i, 'credentials file'],
  [/\.(pem|key|pfx|p12|kdbx)$/i, 'key or certificate'],
  [/\.(log|lock)$/i, 'log or lock file'],
  [/\.(mp4|mkv|avi|mov|m2ts)$/i, 'video file'],
  [/(^|\/)\.claude\/private\//, 'private word list'],
];

const SECRET_RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/\$2[abxy]\$\d\d\$[./A-Za-z0-9]{53}/, 'password hash'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@"'`<>${}]+:[^\s/@"'`<>${}]+@/i, 'address containing a password'],
  [/["']?\b[\w-]*(?:password|passwd|secret|api[_-]?key|token)\b["']?\s*[:=]\s*["'][^"'\s${}<>]{4,}["']/i, 'password or key value'],
  [/(?<![\w\\])\\\\[A-Za-z0-9][\w.-]*\\[\w$.-]+/, 'network share path'],
  [/(?<![\w\\])\\\\\\\\[A-Za-z0-9][\w.-]*\\\\[\w$.-]+/, 'network share path'],
];
const EMAIL = /\b[\w.+-]+@([\w-]+(?:\.[\w-]+)+)\b/g;
const IPV4 = /(?<![\w.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\w]|\.\d)/g;

function ipAllowed([a, b, c, d]) {
  if ([a, b, c, d].some((n) => n > 255)) return true;             // not an address
  if (a === 127 || a === 0 || a === 255) return true;             // loopback, any, mask
  if (a === 192 && b === 0 && c === 2) return true;               // documentation ranges
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return a === 233 && b === 252 && c === 0;
}
const emailAllowed = (d) => /(^|\.)(example\.(com|org|net)|test|invalid|localhost|noreply\.github\.com)$/i.test(d);

const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(path.relative(root, p));
  }
  return out;
}
let isRepo = true;
try { git('rev-parse', '--show-toplevel'); } catch { isRepo = false; }
if (staged && !isRepo) fail('--staged needs a git repository');

let files;
try {
  files = staged ? git('diff', '--cached', '--name-only', '--relative', '--diff-filter=ACMR', '-z').split('\0')
    : isRepo ? git('ls-files', '-co', '--exclude-standard', '-z').split('\0')
      : walk(root);
} catch (e) { fail(e.message); }
files = [...new Set(files.filter(Boolean).map((f) => f.replaceAll('\\', '/')))].sort();
if (!files.length) fail(staged ? 'nothing is staged' : 'the folder has no files');

// A staged check must read what will be committed, not the copy on disk.
// One git process reads everything; one process per file is far too slow.
function readStaged(list) {
  const out = execFileSync('git', ['-C', root, 'cat-file', '--batch'], {
    input: list.map((f) => `:./${f}\n`).join(''), maxBuffer: 2 ** 31 - 1, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const found = new Map();
  let at = 0;
  for (const f of list) {
    const eol = out.indexOf(10, at);
    const head = out.toString('utf8', at, eol).split(' ');
    at = eol + 1;
    if (head[1] !== 'blob') continue;                             // reported below as unreadable
    const size = Number(head[2]);
    found.set(f, out.subarray(at, at + size));
    at += size + 1;
  }
  return found;
}
let stagedFiles = null;
try { if (staged) stagedFiles = readStaged(files); } catch (e) { fail(e.message); }
const read = (f) => {
  if (!staged) return readFileSync(path.join(root, f));
  if (!stagedFiles.has(f)) throw new Error('not in the index');
  return stagedFiles.get(f);
};

// Names of the site are private. The list lives outside the repository, in a folder above it.
function findWordFile() {
  for (const start of [root, path.dirname(fileURLToPath(import.meta.url))]) {
    for (let dir = start; ; dir = path.dirname(dir)) {
      const f = path.join(dir, '.claude', 'private', 'clean-words.txt');
      if (existsSync(f)) return f;
      if (path.dirname(dir) === dir) break;
    }
  }
  return null;
}
const wordFile = findWordFile();
const words = wordFile
  ? readFileSync(wordFile, 'utf8').split(/\r?\n/).map((w) => w.trim().toLowerCase()).filter((w) => w && !w.startsWith('#'))
  : null;

const problems = [];
const notes = [];
const add = (f, line, rule) => problems.push({ f, line, rule });
const isVideo = (b) => b.length > 376 && b[0] === 0x47 && b[188] === 0x47 && b[376] === 0x47;

let checked = 0;
for (const f of files) {
  if (!staged && !existsSync(path.join(root, f))) continue;        // deleted but still listed
  for (const [re, why] of FORBIDDEN) if (re.test(f)) { add(f, 0, why); break; }
  if (words?.some((w) => f.toLowerCase().includes(w))) add(f, 0, 'site-specific word in the file name');
  if (!staged && lstatSync(path.join(root, f)).isSymbolicLink()) { notes.push(`${f}: link, not followed`); continue; }

  let buf;
  try { buf = read(f); } catch { add(f, 0, 'could not be read'); continue; }
  checked++;
  if (isVideo(buf)) { add(f, 0, 'video file'); continue; }
  if (buf.length > LARGE) notes.push(`${f}: ${(buf.length / 1048576).toFixed(1)} MB`);
  if (buf.subarray(0, 8000).includes(0)) continue;                 // binary
  if (buf.length > MAX_TEXT) { add(f, 0, 'text too large to check'); continue; }

  const lockfile = /(^|\/)package-lock\.json$/.test(f);
  const svg = /\.svg$/i.test(f);
  const labels = /(^|\/)i18n\/[\w-]+\.json$/.test(f);              // screen text, where a label may be called password
  buf.toString('utf8').split(/\r?\n/).forEach((text, i) => {
    if (/clean-ok:\s*\S/.test(text)) return;
    const n = i + 1;
    for (const [re, why] of SECRET_RULES) if (re.test(text) && !(labels && why === 'password or key value')) add(f, n, why);
    if (words?.some((w) => text.toLowerCase().includes(w))) add(f, n, 'site-specific word');
    if (!lockfile) for (const m of text.matchAll(EMAIL)) if (!emailAllowed(m[1])) { add(f, n, 'email address'); break; }
    if (!lockfile && !svg) for (const m of text.matchAll(IPV4)) if (!ipAllowed(m.slice(1, 5).map(Number))) { add(f, n, 'network address'); break; }
  });
}

const seen = new Set();
const list = problems.filter((p) => { const k = `${p.f}:${p.line}:${p.rule}`; return !seen.has(k) && seen.add(k); });
for (const p of list) console.log(`${p.f}${p.line ? `:${p.line}` : ''}  ${p.rule}`);
if (notes.length) console.log(`\nWorth a look:\n${notes.map((x) => `  ${x}`).join('\n')}`);
if (!words) console.log('\nIncomplete: no .claude/private/clean-words.txt here or in a folder above, so site-specific words were not checked.');
console.log(`\n${checked} files checked, ${list.length} problems found.`);
process.exit(list.length ? 1 : 0);
