// Fails when a tracked file holds something that must not be published: a credential, a path from a private machine,
// a reference to private planning files, or a character the writing rules ban.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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

// Binary files cannot be read line by line, so each one is looked at by hand and recorded here by content hash.
// A changed or new binary is a finding again until it has been reviewed.
const REVIEWED_BINARIES: Record<string, string> = {
  'docs/assets/vesuna-banner.png': '775979de96f43d6ebc7a3540bb546068af0819cb98f4f48153ec74dfc72fbfec',
  'web/assets/report.mp4': 'd82bdda4b0158ea7ad1b5c6e996665281b9b6b0701627db8b7d0e966508d9b2d',
  'web/assets/veil.mp4': '5fe5f4143854ac11778ce368e46a19af1d9768e9d7205c76e9ac432292f45f37',
  'web/assets/lighthouse-alternate.webp': '865d2d5d2b577713966e8a3f799ffcebae5fdbb96eadfca1cf0e5c87a12fc419',
  'web/assets/lighthouse.webp': '261e42f566ac4432a6e1119817b11231f7356fc417ba86c80bb22d170fa1d7cd',
  'web/assets/lighthouse.mp3': '9c7de221dd43939f2224b343b6b74f6dc1838d66cc2dede61ffceeb8fd6c26b6',
  'web/assets/deepgram-voice.mp3': '102de770991bccb05c80df29885799ef9c947262aecbcf62fc35d5654ef8cb4d',
  'web/assets/replicate-cover.webp': 'b98bdcfc45c06c41935121f9432e5d9893c36887b50c4120e0d2014957294b78',
  'web/assets/headland.webp': '3aefcb967fa39a7ae395971d95c0bf5405cbd081dadfe4ffb607aae5038b4c15',
  'web/assets/summit.webp': '151b1102a60260912e771c14a2ee5b001cc1b2d770fe685dd9385217f53960a2',
  'web/assets/beacon.webp': '7c4a0c709807d0acf30e8dfac28878fe795809c70d27b4b6b019bebb53f76a6b',
  'web/assets/newsreader.woff2': '6e4f2958c3a7c4a80acde4e5a679abe7e01bc1e30b92be3c7a8b696ef401d101',
  'web/assets/newsreader-italic.woff2': '5dfcd10d24af8c82927ba57f7983dd997f7b200594c09c35a1b1ed9fc4597506',
  'web/assets/inter.woff2': '7607354f1c7c3affaa83d5efbc70b35528d5f4a9d2976f5537c21a5ffc9caa90',
  // 1200 by 630 link-preview image. Chunks: IHDR, pHYs, IDAT, IEND. No text or location metadata.
  'web/assets/preview.png': '064a8456a37e5fac2ffe0b7209265fc0f2f5fa96e7af5be81a41b4ecbbca4a9a',
};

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
    const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
    if (REVIEWED_BINARIES[file] !== hash) findings.push(`${file}: binary file, review by hand`);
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
