/**
 * Turns a recorded evidence file into what the proof page may say. The rule is that nothing here can read as a pass
 * unless every expected case has exactly one passing row, recorded for the exact commit being served.
 */

export interface CaseDefinition {
  id: string;
  area: string;
  setup: string;
  action: string;
  requiredEvidence: string;
}

export type CaseStatus = 'pass' | 'fail' | 'not_run';

export interface EvidenceCase {
  id: string;
  status: CaseStatus;
  tests: string[];
}

export interface EvidenceFile {
  schema: 1;
  commit: string;
  dirty: boolean;
  generatedAt: string;
  level: string;
  command: string;
  runtime: string;
  tests: { name: string; status: 'pass' | 'fail' | 'skip'; durationMs: number }[];
  cases: EvidenceCase[];
}

export type ProofStatus = 'pending' | 'passed' | 'failed' | 'incomplete' | 'stale' | 'invalid';

export interface Proof {
  status: ProofStatus;
  message: string;
  build: string;
  problems: string[];
  evidence: null | {
    commit: string;
    dirty: boolean;
    generatedAt: string;
    level: string;
    command: string;
    runtime: string;
    totals: {
      cases: number;
      casesPassed: number;
      casesFailed: number;
      casesNotRun: number;
      tests: number;
      testsPassed: number;
      testsFailed: number;
      testsSkipped: number;
    };
    cases: (CaseDefinition & { status: CaseStatus; tests: string[] })[];
  };
}

const CASE_ID = /\bC\d{2}\b/g;

/** Case IDs named in a test title. "C16 to C18" covers the range. */
export function caseIds(testName: string): string[] {
  const ids = new Set(testName.match(CASE_ID) ?? []);
  for (const [, from, to] of testName.matchAll(/\bC(\d{2}) to C(\d{2})\b/g)) {
    for (let n = Number(from); n <= Number(to); n += 1) ids.add(`C${String(n).padStart(2, '0')}`);
  }
  return [...ids].sort();
}

/** A case passes only when at least one test names it and every such test passed. A skipped test leaves it not run. */
export function foldCases(definitions: CaseDefinition[], tests: EvidenceFile['tests']): EvidenceCase[] {
  return definitions.map(({ id }) => {
    const mine = tests.filter((test) => caseIds(test.name).includes(id));
    let status: CaseStatus = 'pass';
    if (mine.some((test) => test.status === 'fail')) status = 'fail';
    else if (mine.length === 0 || mine.some((test) => test.status === 'skip')) status = 'not_run';
    return { id, status, tests: mine.map((test) => test.name) };
  });
}

function wellFormed(value: unknown): value is EvidenceFile {
  if (typeof value !== 'object' || value === null) return false;
  const e = value as Record<string, unknown>;
  const text = (field: string) => typeof e[field] === 'string' && (e[field] as string).length > 0;
  if (e.schema !== 1 || !text('commit') || !text('generatedAt') || !text('level') || !text('command') || !text('runtime')) return false;
  if (typeof e.dirty !== 'boolean' || !Array.isArray(e.tests) || !Array.isArray(e.cases)) return false;
  if (Number.isNaN(Date.parse(e.generatedAt as string))) return false;
  const testOk = (t: unknown) => {
    const r = t as Record<string, unknown>;
    return typeof r === 'object' && r !== null && typeof r.name === 'string' && ['pass', 'fail', 'skip'].includes(r.status as string);
  };
  const caseOk = (c: unknown) => {
    const r = c as Record<string, unknown>;
    return (
      typeof r === 'object' && r !== null && typeof r.id === 'string' && ['pass', 'fail', 'not_run'].includes(r.status as string) && Array.isArray(r.tests)
    );
  };
  return e.tests.every(testOk) && e.cases.every(caseOk);
}

const pending = (build: string, status: ProofStatus, message: string, problems: string[] = []): Proof => ({ status, message, build, problems, evidence: null });

/**
 * @param raw     the evidence file's text, or null when there is none
 * @param build   the commit the server is running, full or abbreviated
 */
export function evaluateProof(raw: string | null, build: string, definitions: CaseDefinition[]): Proof {
  if (raw === null) return pending(build, 'pending', 'Checks pending');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return pending(build, 'invalid', 'The recorded checks could not be read', ['The evidence file is not valid JSON.']);
  }
  if (!wellFormed(parsed)) return pending(build, 'invalid', 'The recorded checks could not be read', ['The evidence file does not have the expected fields.']);

  const problems: string[] = [];
  const seen = new Map<string, EvidenceCase>();
  const duplicates = new Set<string>();
  for (const row of parsed.cases) {
    if (seen.has(row.id)) duplicates.add(row.id);
    else seen.set(row.id, row);
  }
  const expected = new Set(definitions.map((d) => d.id));
  const unknown = [...seen.keys()].filter((id) => !expected.has(id));

  // Case results are worked out again from the test rows. The file's own case rows are only checked against that,
  // so a file cannot claim a case its tests do not show. A case with no row, or with two, counts as not run.
  const recount = new Map(foldCases(definitions, parsed.tests).map((row) => [row.id, row]));
  const disagree: string[] = [];
  const cases = definitions.map((definition) => {
    const row = seen.get(definition.id);
    const counted = recount.get(definition.id)!;
    const trusted = row && !duplicates.has(definition.id);
    if (trusted && row.status !== counted.status) disagree.push(definition.id);
    return { ...definition, status: trusted ? counted.status : ('not_run' as CaseStatus), tests: trusted ? counted.tests : [] };
  });
  const count = (status: CaseStatus) => cases.filter((c) => c.status === status).length;
  const tests = (status: string) => parsed.tests.filter((t) => t.status === status).length;
  const totals = {
    cases: cases.length,
    casesPassed: count('pass'),
    casesFailed: count('fail'),
    casesNotRun: count('not_run'),
    tests: parsed.tests.length,
    testsPassed: tests('pass'),
    testsFailed: tests('fail'),
    testsSkipped: tests('skip'),
  };
  const evidence = {
    commit: parsed.commit,
    dirty: parsed.dirty,
    generatedAt: parsed.generatedAt,
    level: parsed.level,
    command: parsed.command,
    runtime: parsed.runtime,
    totals,
    cases,
  };

  const sameCommit = build.length >= 7 && /^[0-9a-f]+$/.test(build) && parsed.commit.startsWith(build);
  const missing = definitions.filter((d) => !seen.has(d.id)).map((d) => d.id);
  if (parsed.tests.length === 0) problems.push('The record lists no tests.');
  if (disagree.length) problems.push(`The case results do not match the test results for: ${disagree.join(', ')}.`);
  if (duplicates.size) problems.push(`Listed more than once, so not counted: ${[...duplicates].join(', ')}.`);
  if (unknown.length) problems.push(`Rows for cases that are not on the list were ignored: ${unknown.join(', ')}.`);
  if (missing.length) problems.push(`No result recorded for: ${missing.join(', ')}.`);
  if (!sameCommit) problems.push(`The checks were recorded for commit ${parsed.commit.slice(0, 12)}, and this server is running ${build}.`);
  if (parsed.dirty) problems.push('The checks ran on a working tree with uncommitted changes.');
  if (totals.casesFailed)
    problems.push(
      `Failed: ${cases
        .filter((c) => c.status === 'fail')
        .map((c) => c.id)
        .join(', ')}.`,
    );
  const notRun = cases.filter((c) => c.status === 'not_run' && seen.has(c.id) && !duplicates.has(c.id)).map((c) => c.id);
  if (notRun.length) problems.push(`Not run: ${notRun.join(', ')}.`);
  if (totals.testsFailed) problems.push(`${totals.testsFailed} of ${totals.tests} tests failed.`);
  if (totals.testsSkipped) problems.push(`${totals.testsSkipped} of ${totals.tests} tests were skipped.`);

  let status: ProofStatus;
  let message: string;
  if (duplicates.size) [status, message] = ['invalid', 'The recorded checks list a case more than once'];
  else if (parsed.tests.length === 0 || disagree.length) [status, message] = ['invalid', 'The recorded case results do not match the recorded tests'];
  else if (!sameCommit) [status, message] = ['stale', 'The recorded checks are for a different build'];
  else if (totals.casesFailed || totals.testsFailed) [status, message] = ['failed', `${totals.casesFailed} of ${totals.cases} cases failed for build ${build}`];
  else if (problems.length)
    [status, message] = ['incomplete', `${totals.casesPassed} of ${totals.cases} cases passed for build ${build}, and the record is incomplete`];
  else [status, message] = ['passed', `${totals.casesPassed} of ${totals.cases} cases passed locally for build ${build}`];

  return { status, message, build, problems, evidence };
}
