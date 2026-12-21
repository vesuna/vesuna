import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { evidenceFile } from '../src/api/node-files.ts';
import { type CaseDefinition, caseIds, type EvidenceFile, evaluateProof, foldCases } from '../src/proof.ts';
import { openDb } from './helpers.ts';
import { startApp } from './http-helpers.ts';

const COMMIT = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const BUILD = COMMIT.slice(0, 12);
const DEFINITIONS: CaseDefinition[] = ['C01', 'C02', 'C03'].map((id) => ({
  id,
  area: 'budget',
  setup: 's',
  action: 'a',
  requiredEvidence: `evidence for ${id}`,
}));

function evidence(change: (file: EvidenceFile) => void = () => {}): string {
  const tests: EvidenceFile['tests'] = [
    { name: 'C01 first', status: 'pass', durationMs: 1 },
    { name: 'C02 second', status: 'pass', durationMs: 1 },
    { name: 'C03 third', status: 'pass', durationMs: 1 },
    { name: 'no case, still counted as a test', status: 'pass', durationMs: 1 },
  ];
  const file: EvidenceFile = {
    schema: 1,
    commit: COMMIT,
    dirty: false,
    generatedAt: '2026-01-15T12:00:00.000Z',
    level: 'Local integration',
    command: 'npm run evidence',
    runtime: 'Node test',
    tests,
    cases: foldCases(DEFINITIONS, tests),
  };
  change(file);
  return JSON.stringify(file);
}

test('a complete, clean record for the served commit is the only thing that reads as a pass', () => {
  const proof = evaluateProof(evidence(), BUILD, DEFINITIONS);
  assert.equal(proof.status, 'passed');
  assert.equal(proof.message, `3 of 3 cases passed locally for build ${BUILD}`);
  assert.deepEqual(proof.problems, []);
  assert.deepEqual(proof.evidence?.totals, {
    cases: 3,
    casesPassed: 3,
    casesFailed: 0,
    casesNotRun: 0,
    tests: 4,
    testsPassed: 4,
    testsFailed: 0,
    testsSkipped: 0,
  });
});

test('C23 no evidence, unreadable evidence and malformed evidence never show a result', () => {
  assert.equal(evaluateProof(null, BUILD, DEFINITIONS).status, 'pending');
  for (const raw of [
    '',
    '{',
    '[]',
    '{"schema":1}',
    evidence((f) => Object.assign(f, { schema: 2 })),
    evidence((f) => Object.assign(f, { cases: 'all good' })),
  ]) {
    const proof = evaluateProof(raw, BUILD, DEFINITIONS);
    assert.equal(proof.status, 'invalid', raw.slice(0, 20));
    assert.equal(proof.evidence, null);
  }
});

test('C23 a record for another commit is stale, including a served tree with uncommitted changes', () => {
  for (const build of ['ffffffffffff', `${BUILD}-modified`, 'uncommitted', 'a1b', '']) {
    const proof = evaluateProof(evidence(), build, DEFINITIONS);
    assert.equal(proof.status, 'stale', build);
    assert.doesNotMatch(proof.message, /passed/);
  }
  const dirty = evaluateProof(
    evidence((f) => Object.assign(f, { dirty: true })),
    BUILD,
    DEFINITIONS,
  );
  assert.equal(dirty.status, 'incomplete');
  assert.match(dirty.problems.join(' '), /uncommitted changes/);
});

test('C23 a missing case is counted as not run and the record is incomplete', () => {
  const proof = evaluateProof(
    evidence((f) => f.cases.pop()),
    BUILD,
    DEFINITIONS,
  );
  assert.equal(proof.status, 'incomplete');
  assert.deepEqual([proof.evidence?.totals.cases, proof.evidence?.totals.casesPassed, proof.evidence?.totals.casesNotRun], [3, 2, 1]);
  assert.match(proof.problems.join(' '), /No result recorded for: C03\./);
  assert.match(proof.message, /2 of 3 cases passed .* incomplete/);
});

test('C23 a duplicate row is not counted twice and cannot make the record pass', () => {
  const proof = evaluateProof(
    evidence((f) => f.cases.push({ id: 'C01', status: 'pass', tests: ['C01 first'] })),
    BUILD,
    DEFINITIONS,
  );
  assert.equal(proof.status, 'invalid');
  assert.equal(proof.evidence?.totals.cases, 3);
  assert.equal(proof.evidence?.totals.casesPassed, 2, 'the duplicated case is not counted as passed at all');
  assert.equal(proof.evidence?.cases.length, 3);
  // A duplicate that tries to hide a failure behind a passing row fares no better.
  const hidden = evaluateProof(
    evidence((f) => {
      f.cases[0]!.status = 'fail';
      f.cases.push({ id: 'C01', status: 'pass', tests: [] });
    }),
    BUILD,
    DEFINITIONS,
  );
  assert.equal(hidden.status, 'invalid');
});

test('C23 a failing case, a failing uncased test and a skipped test each block the pass', () => {
  const failed = evaluateProof(
    evidence((f) => {
      f.tests[1]!.status = 'fail';
      f.cases = foldCases(DEFINITIONS, f.tests);
    }),
    BUILD,
    DEFINITIONS,
  );
  assert.equal(failed.status, 'failed');
  assert.equal(failed.message, `1 of 3 cases failed for build ${BUILD}`);
  assert.match(failed.problems.join(' '), /Failed: C02\./);

  const stray = evaluateProof(
    evidence((f) => Object.assign(f.tests[3]!, { status: 'fail' })),
    BUILD,
    DEFINITIONS,
  );
  assert.equal(stray.status, 'failed');

  const skipped = evaluateProof(
    evidence((f) => {
      f.tests[2]!.status = 'skip';
      f.cases = foldCases(DEFINITIONS, f.tests);
    }),
    BUILD,
    DEFINITIONS,
  );
  assert.equal(skipped.status, 'incomplete');
  assert.equal(skipped.evidence?.cases[2]?.status, 'not_run');

  const extra = evaluateProof(
    evidence((f) => f.cases.push({ id: 'C99', status: 'pass', tests: [] })),
    BUILD,
    DEFINITIONS,
  );
  assert.equal(extra.status, 'incomplete');
  assert.equal(extra.evidence?.totals.cases, 3);
});

test('C23 case rows that claim more than the test rows show are rejected', () => {
  const allPass = DEFINITIONS.map((d) => ({ id: d.id, status: 'pass' as const, tests: [] }));
  const noTests = evaluateProof(
    evidence((f) => Object.assign(f, { tests: [], cases: allPass })),
    BUILD,
    DEFINITIONS,
  );
  assert.equal(noTests.status, 'invalid');
  assert.equal(noTests.evidence?.totals.casesPassed, 0);

  const fewTests = evaluateProof(
    evidence((f) => Object.assign(f, { tests: f.tests.slice(0, 1), cases: allPass })),
    BUILD,
    DEFINITIONS,
  );
  assert.equal(fewTests.status, 'invalid');
  assert.match(fewTests.problems.join(' '), /do not match the test results for: C02, C03\./);

  // The case row says pass while its own test row says fail.
  const edited = evaluateProof(
    evidence((f) => Object.assign(f.tests[1]!, { status: 'fail' })),
    BUILD,
    DEFINITIONS,
  );
  assert.notEqual(edited.status, 'passed');
  assert.equal(edited.evidence?.cases[1]?.status, 'fail');
});

test('C23 the evidence runner records a failure inside describe(), a failing subtest and a skip', async () => {
  // The test runner ignores a nested run inside a test process, so the runner gets a process of its own.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const fixture = fileURLToPath(new URL('./fixtures/nested.fixture.ts', import.meta.url));
  const ran = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/run-suite.ts', import.meta.url)), fixture], { env, encoding: 'utf8' });
  const recorded: EvidenceFile['tests'] = JSON.parse(ran.stdout);
  // The reason for a failure reaches the log, so a failed run can be diagnosed, and stays out of the record.
  assert.match(ran.stderr, /FAILED: C02 nested failing test\n[\s\S]*1 !== 2/);
  assert.doesNotMatch(ran.stdout, /!==|AssertionError/);
  const byName = Object.fromEntries(recorded.map((r) => [r.name, r.status]));
  assert.deepEqual(byName, {
    'C01 nested passing test': 'pass',
    'C02 nested failing test': 'fail',
    'C03 nested skipped test': 'skip',
    'C04 test with a failing subtest': 'fail',
    'top-level passing test': 'pass',
  });
  const four: CaseDefinition[] = ['C01', 'C02', 'C03', 'C04'].map((id) => ({ id, area: 'a', setup: 's', action: 'a', requiredEvidence: 'e' }));
  assert.deepEqual(
    foldCases(four, recorded).map((c) => c.status),
    ['pass', 'fail', 'not_run', 'fail'],
  );
});

test('case IDs are read from test names, ranges included, and a case with no test is not run', () => {
  assert.deepEqual(caseIds('C16 to C18 over HTTP: only an owner approves'), ['C16', 'C17', 'C18']);
  assert.deepEqual(caseIds('C11 and C13 over HTTP'), ['C11', 'C13']);
  assert.deepEqual(caseIds('status page renders'), []);
  const folded = foldCases(DEFINITIONS, [
    { name: 'C01 a', status: 'pass', durationMs: 1 },
    { name: 'C01 b', status: 'fail', durationMs: 1 },
    { name: 'C02 a', status: 'pass', durationMs: 1 },
  ]);
  assert.deepEqual(
    folded.map((c) => c.status),
    ['fail', 'pass', 'not_run'],
  );
});

const db = openDb();
const directory = mkdtempSync(join(tmpdir(), 'job-budget-proof-'));
after(async () => {
  rmSync(directory, { recursive: true, force: true });
  await db.end();
});

test('C23 over HTTP: /api/proof follows the evidence file for the served build and never upgrades it', async () => {
  const evidencePath = join(directory, 'latest.json');
  const app = await startApp(db, { build: BUILD, readEvidence: evidenceFile(evidencePath) });
  const read = async () =>
    (await (await fetch(`${app.url}/api/proof`)).json()) as { status: string; message: string; evidence: { totals: { cases: number } } | null };
  try {
    assert.equal((await read()).status, 'pending');

    const all = (await import('../src/proof.ts')).foldCases;
    const definitions: CaseDefinition[] = JSON.parse((await import('node:fs')).readFileSync(new URL('../evidence/cases.json', import.meta.url), 'utf8'));
    assert.equal(definitions.length, 34);
    const tests = definitions.map((d) => ({ name: `${d.id} recorded`, status: 'pass' as const, durationMs: 1 }));
    const complete: EvidenceFile = { ...JSON.parse(evidence()), tests, cases: all(definitions, tests) };

    writeFileSync(evidencePath, JSON.stringify(complete));
    const passed = await read();
    assert.equal(passed.status, 'passed');
    assert.equal(passed.evidence?.totals.cases, 34);

    writeFileSync(evidencePath, JSON.stringify({ ...complete, commit: 'b'.repeat(40) }));
    assert.equal((await read()).status, 'stale');

    writeFileSync(evidencePath, JSON.stringify({ ...complete, cases: complete.cases.slice(1) }));
    assert.equal((await read()).status, 'incomplete');

    writeFileSync(evidencePath, '{"schema":');
    assert.equal((await read()).status, 'invalid');
  } finally {
    await app.close();
  }
});
