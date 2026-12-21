// Runs the whole suite once and records what happened per test and per acceptance case.
// Usage: npm run evidence. Writes artifacts/evidence/latest.json and latest.md. Exits non-zero unless every case passed.
import { execFileSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { runSuite } from '../src/evidence-run.ts';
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
const files = globSync('tests/**/*.test.ts').sort();
// Why a test failed is printed here for whoever reads the run. It is not written to the evidence file.
const tests = await runSuite(files, (name, reason) => console.error(`\nFAILED: ${name}\n${reason}\n`));

// The tree is read again after the run. If it moved or changed while the tests ran, the record is not for one commit.
try {
  if (git('rev-parse', 'HEAD') !== commit || git('status', '--porcelain').length > 0) dirty = true;
} catch {
  dirty = true;
}

const evidence: EvidenceFile = {
  schema: 1,
  commit,
  dirty,
  generatedAt: new Date().toISOString(),
  level: 'Local integration: in-memory SQLite database, in-process test doubles, installed Chrome. No hosted test, no live provider.',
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
