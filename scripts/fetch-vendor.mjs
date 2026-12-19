// Fetches the two programs that go into the package, and checks that they are exactly the ones that were tested.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const NODE_VERSION = 'v24.24.0';
export const vendor = path.resolve(import.meta.dirname, '..', 'vendor');
const FILES = [
  { file: 'node.zip', url: `https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-win-x64.zip`, sha256: '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc' },
  // Not signed. This is the fingerprint of the file that was tested.
  { file: 'winsw.exe', url: 'https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW.NET461.exe', sha256: 'b5066b7bbdfba1293e5d15cda3caaea88fbeab35bd5b38c41c913d492aadfc4f' },
];

export async function fetchVendor() {
  mkdirSync(vendor, { recursive: true });
  for (const { file, url, sha256 } of FILES) {
    const to = path.join(vendor, file);
    if (!existsSync(to)) {
      console.log(`Fetching ${url}`);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      writeFileSync(to, Buffer.from(await res.arrayBuffer()));
    }
    const got = createHash('sha256').update(readFileSync(to)).digest('hex');
    if (got !== sha256) { rmSync(to); throw new Error(`${file} is not the file that was tested: ${got}`); }
  }
  const node = path.join(vendor, 'node');
  if (!existsSync(path.join(node, 'node.exe')) || spawnSync(path.join(node, 'node.exe'), ['--version'], { encoding: 'utf8' }).stdout.trim() !== NODE_VERSION) {
    rmSync(node, { recursive: true, force: true });
    const r = spawnSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', path.join(vendor, 'node.zip'), '-C', vendor], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    renameSync(path.join(vendor, `node-${NODE_VERSION}-win-x64`), node);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await fetchVendor();
