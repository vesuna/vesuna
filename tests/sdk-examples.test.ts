import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

for (const [slug, first, second] of [
  ['langchain', 'INV-101 is paid', 'INV-102 is pending'],
  ['openai-agents', 'Billing', 'Technical support'],
  ['vercel-ai', 'Delivery $8.00', 'Delivery $16.00'],
] as const) {
  test(slug + ' local project skips a replay and enforces both limits', () => {
    for (const raised of [false, true]) {
      const log = execFileSync(process.execPath, ['examples/' + slug + '/index.ts', ...(raised ? ['--raise'] : [])], {
        encoding: 'utf8',
        timeout: 30000,
        env: { VESUNA_TOKEN: '' },
      });
      assert.ok(log.includes('first-step settled ' + first));
      assert.ok(log.includes('first-step replayed callback skipped'));
      assert.ok(log.includes(raised ? 'second-step settled ' + second : 'second-step blocked callback skipped'));
      assert.ok(log.includes('Callback count: ' + (raised ? 2 : 1)));
    }
  });
}
