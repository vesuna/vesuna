// Fails when a tracked file holds something that must not be published: a credential, a path from a private machine,
// a reference to private planning files, or a character the writing rules ban.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const RULES: { name: string; pattern: RegExp; skip?: RegExp }[] = [
  { name: 'private key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  {
    name: 'provider key',
    pattern:
      /\b(sk-[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})/,
  },
  // Test fixtures build their sentinel secrets at run time or mark them, so a literal assignment is a finding.
  { name: 'assigned secret', pattern: /\b(api[_-]?key|secret|password|passwd)\b\s*[:=]\s*['"][^'"\s]{12,}['"]/i, skip: /^tests\// },
  { name: 'home directory path', pattern: /(\/Users\/|\/home\/[a-z]|[A-Z]:\\Users\\)/ },
  { name: 'private planning file', pattern: /\b(START-HERE|STATUS|X-KIT|PROOF-AND-LAUNCH|DESIGN|BUILD)\.md\b/ },
  { name: 'em dash', pattern: /\u2014/ },
  { name: 'personal mailbox', pattern: /[A-Za-z0-9._%+-]+@(gmail|yahoo|outlook|hotmail|icloud|proton)\.[a-z.]+/i },
];

const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  .toString()
  .split('\0')
  .filter((file) => file && file !== 'package-lock.json' && file !== 'scripts/scan.ts');

const findings: string[] = [];
for (const file of files) {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  if (text.includes('\0')) {
    findings.push(`${file}: binary file, review by hand`);
    continue;
  }
  const lines = text.split('\n');
  for (const rule of RULES) {
    if (rule.skip?.test(file)) continue;
    lines.forEach((line, index) => {
      if (rule.pattern.test(line)) findings.push(`${file}:${index + 1}: ${rule.name}`);
    });
  }
}

if (findings.length) {
  console.error(findings.join('\n'));
  console.error(`\n${findings.length} finding${findings.length === 1 ? '' : 's'} in ${files.length} files.`);
  process.exitCode = 1;
} else console.log(`Scan clean: ${files.length} files, ${RULES.length} rules.`);
