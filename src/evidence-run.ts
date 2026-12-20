import { run } from 'node:test';
import type { EvidenceFile } from './proof.ts';

type Recorded = EvidenceFile['tests'][number];

interface Completion {
  name: string;
  nesting: number;
  file?: string;
  skip?: string | boolean;
  details: { duration_ms: number; type?: string; error?: unknown };
}

/**
 * Runs test files and returns one record per test. A test inside describe() counts as its own test, so a failure there
 * cannot hide behind the suite. A subtest counts through its parent test, which fails when the subtest fails.
 *
 * `onFailure` receives the reason a test failed. The reason goes to the caller's log and never into the evidence file,
 * because an assertion message can hold paths and values that do not belong in a published record.
 */
export async function runSuite(files: string[], onFailure?: (name: string, reason: string) => void): Promise<Recorded[]> {
  // Children finish before their parent, so they wait here until the parent says whether it was a suite or a test.
  const waiting = new Map<string, { nesting: number; record: Recorded }[]>();

  const record = (status: 'pass' | 'fail') => (event: Completion) => {
    const key = event.file ?? '';
    const list = waiting.get(key) ?? [];
    waiting.set(key, list);
    const children = list.filter((entry) => entry.nesting > event.nesting);
    const own: Recorded = {
      name: event.name,
      status: status === 'pass' && event.skip !== undefined ? 'skip' : status,
      durationMs: Math.round(event.details.duration_ms),
    };
    if (event.details.type === 'suite') {
      for (const child of children) child.nesting = event.nesting;
      // A suite that failed with no failing test inside it broke in a hook, and that must still be seen.
      if (status === 'fail' && !children.some((child) => child.record.status === 'fail')) list.push({ nesting: event.nesting, record: own });
      return;
    }
    waiting.set(key, [...list.filter((entry) => entry.nesting <= event.nesting), { nesting: event.nesting, record: own }]);
  };

  await new Promise<void>((resolve, reject) => {
    const stream = run({ files, concurrency: true });
    stream.on('test:pass', record('pass'));
    stream.on('test:fail', record('fail'));
    stream.on('test:fail', (event: Completion) => {
      if (event.details.type !== 'suite') onFailure?.(event.name, failureReason(event.details.error));
    });
    stream.on('error', reject);
    stream.on('end', resolve);
    stream.resume();
  });

  return [...waiting.values()].flatMap((list) => list.map((entry) => entry.record)).sort((a, b) => a.name.localeCompare(b.name));
}

/** The test runner wraps the thrown error, so the useful text is on its cause. */
function failureReason(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  if (cause instanceof Error) return (cause.stack ?? cause.message).split('\n').slice(0, 12).join('\n');
  return String(cause);
}
