// Runs the whole suite once and records what happened per test and per acceptance case.
// Usage: npm run evidence. Writes artifacts/evidence/latest.json and latest.md. Exits non-zero unless every case passed.
import { execFileSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { run } from 'node:test';
import { type CaseDefinition, type EvidenceFile, evaluateProof, foldCases } from '../src/proof.ts';

const git = (...args: string[]) =>
  execFileSync('git', args, { stdio: ['ignore', 'pipe', 'ignore'] })
    .toString()
    .trim();

let commit = 'uncommitted';
let dirty = true;
try {
  commit = git('rev-parse', 'HEAD');
  dirty = git('status', '--porcelain').length > 0;
} catch {}

const definitions: CaseDefinition[] = JSON.parse(readFileSync(new URL('../evidence/cases.json', import.meta.url), 'utf8'));
const tests: EvidenceFile['tests'] = [];
const files = globSync('tests/**/*.test.ts').sort();

await new Promise<void>((resolve, reject) => {
  const stream = run({ files, concurrency: true });
  const record =
    (status: 'pass' | 'fail') => (event: { name: string; nesting: number; skip?: string | boolean; details: { duration_ms: number; type?: string } }) => {
      // File-level wrappers are reported as suites. Only real tests are counted.
      if (event.details.type === 'suite' || event.nesting !== 0) return;
      tests.push({
        name: event.name,
        status: event.skip !== undefined && status === 'pass' ? 'skip' : status,
        durationMs: Math.round(event.details.duration_ms),
      });
    };
  stream.on('test:pass', record('pass'));
  stream.on('test:fail', record('fail'));
  stream.on('error', reject);
  stream.on('end', resolve);
  stream.resume();
});

tests.sort((a, b) => a.name.localeCompare(b.name));
const evidence: EvidenceFile = {
  schema: 1,
  commit,
  dirty,
  generatedAt: new Date().toISOString(),
  level: 'Local integration: disposable Postgres, in-process test doubles, installed Chrome. No hosted test, no live provider.',
  command: 'npm run evidence',
  runtime: `Node ${process.version}, ${process.platform} ${process.arch}`,
  tests,
  cases: foldCases(definitions, tests),
};

const directory = new URL('../artifacts/evidence/', import.meta.url);
mkdirSync(directory, { recursive: true });
writeFileSync(new URL('latest.json', directory), `${JSON.stringify(evidence, null, 2)}\n`);

// The summary goes through the same evaluation the proof page uses, so the two cannot disagree.
const proof = evaluateProof(JSON.stringify(evidence), commit, definitions);
const t = proof.evidence!.totals;
const label = { pass: 'pass', fail: 'FAIL', not_run: 'not run' };
const summary = [
  '# Evidence summary',
  '',
  `Result: ${proof.message}.`,
  '',
  `- Commit: ${commit}${dirty ? ' (uncommitted changes present)' : ''}`,
  `- Recorded: ${evidence.generatedAt}`,
  `- Level: ${evidence.level}`,
  `- Runtime: ${evidence.runtime}`,
  `- Cases: ${t.casesPassed} passed, ${t.casesFailed} failed, ${t.casesNotRun} not run, of ${t.cases}`,
  `- Tests: ${t.testsPassed} passed, ${t.testsFailed} failed, ${t.testsSkipped} skipped, of ${t.tests}`,
  ...(proof.problems.length ? ['', '## Why this is not a pass', '', ...proof.problems.map((p) => `- ${p}`)] : []),
  '',
  '## Cases',
  '',
  '| Case | Area | Result | Tests |',
  '| ---- | ---- | ------ | ----- |',
  ...proof.evidence!.cases.map((c) => `| ${c.id} | ${c.area} | ${label[c.status]} | ${c.tests.length} |`),
  '',
];
writeFileSync(new URL('latest.md', directory), summary.join('\n'));

console.log(summary.slice(2, 10).join('\n'));
for (const problem of proof.problems) console.log(`! ${problem}`);
for (const test of tests.filter((x) => x.status !== 'pass')) console.log(`${test.status.toUpperCase()}: ${test.name}`);
process.exitCode = proof.status === 'passed' ? 0 : 1;
