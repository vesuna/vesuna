import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Collects what the Cloudflare deployment uploads next to the Worker: the web folder and, when one exists, the
// evidence file of the last full run. Prints the build name to pass to the deploy command.
const root = fileURLToPath(new URL('../', import.meta.url));
const out = `${root}dist/cloudflare/assets`;
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(`${root}web`, out, { recursive: true });

const evidence = `${root}artifacts/evidence/latest.json`;
if (existsSync(evidence)) {
  mkdirSync(`${out}/_evidence`);
  cpSync(evidence, `${out}/_evidence/latest.json`);
}

const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
    .toString()
    .trim();
const commit = git('rev-parse', '--short=12', 'HEAD');
// Same rule as the Node server: a tree with uncommitted changes is not the commit it sits on.
console.log(git('status', '--porcelain') ? `${commit}-modified` : commit);
