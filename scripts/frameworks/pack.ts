import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve('artifacts/sdk');
const version = '0.1.1';
const adapters = [
  ['langchain', 'vesuna-langchain', 'LangChain', '@langchain/core'],
  ['openai', 'vesuna-openai-agents', 'OpenAI Agents SDK', '@openai/agents'],
  ['vercel', 'vesuna-vercel-ai', 'Vercel AI SDK', 'ai'],
] as const;
const dev = JSON.parse(readFileSync('package.json', 'utf8')).devDependencies;
execFileSync('node_modules/.bin/tsc', ['-p', 'scripts/frameworks/tsconfig.json'], { stdio: 'inherit' });
for (const [entry, name, sdk, peer] of adapters) {
  const dir = resolve(root, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const file of ['budget', 'adapter', entry]) {
    const out = file === entry ? 'index' : file;
    copyFileSync(resolve(root, 'js', file + '.js'), resolve(dir, out + '.js'));
    if (file === 'budget') {
      const path = resolve(dir, 'budget.js');
      const source = readFileSync(path, 'utf8');
      const tagged = source.replace("const packageTag = '';", 'const packageTag = ' + JSON.stringify(name + '/' + version) + ';');
      if (source === tagged) throw Error('Missing package tag');
      writeFileSync(path, tagged);
    }
    const declarations = readFileSync(resolve(root, 'js', file + '.d.ts'), 'utf8').replace(/(\.\/(?:adapter|budget))\.ts/g, '$1.js');
    writeFileSync(resolve(dir, out + '.d.ts'), declarations);
  }
  copyFileSync('LICENSE', resolve(dir, 'LICENSE'));
  const manifest = {
    name,
    version,
    description: 'Check a Vesuna task budget before a ' + sdk + ' tool calls a provider.',
    license: 'MIT',
    type: 'module',
    main: './index.js',
    types: './index.d.ts',
    exports: { '.': { types: './index.d.ts', import: './index.js', default: './index.js' } },
    files: ['*.js', '*.d.ts', 'LICENSE', 'README.md'],
    sideEffects: false,
    engines: { node: '>=24' },
    repository: { type: 'git', url: 'git+https://github.com/vesuna/vesuna.git', directory: 'scripts/frameworks' },
    homepage: 'https://vesuna.app/developers#sdk-' + entry,
    bugs: { url: 'https://github.com/vesuna/vesuna/issues' },
    peerDependencies: { [peer]: '^' + dev[peer], zod: '^' + dev.zod },
    publishConfig: { access: 'public', registry: 'https://registry.npmjs.org/' },
  };
  writeFileSync(resolve(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  const usage = entry === 'vercel' ? 'const tools = { lookup: lookup };' : 'const tools = [lookup];';
  const readme = [
    '# ' + name,
    '',
    'Budget a server-side ' + sdk + ' tool with Vesuna. Requires Node.js 24+ and ESM. npm installs compatible ' + peer + ' and Zod peers automatically.',
    '',
    '## Quickstart',
    '',
    'Run the [first budget check](https://vesuna.app/docs#frameworks) with a local callback. No paid provider key is required.',
    '',
    'Version 0.1.1 sends the package name and version on budget reservations. Vesuna counts tagged decisions in [public aggregates](https://vesuna.app/proof#sdk-usage). Set reportSdk: false in budget to omit this header. There is no install hook or separate tracking request.',
    '',
    'Create a caller-reported job for provider data-api. Set VESUNA_TOKEN to its operator token, VESUNA_JOB_ID to the job ID and VESUNA_REQUEST_ID to a stable key for this logical step. Keep these values on the server.',
    '',
    '```js',
    "import { createTool } from '" + name + "';",
    "import { z } from 'zod';",
    '',
    'const lookup = createTool({',
    '  budget: {',
    '    token: process.env.VESUNA_TOKEN,',
    '    jobId: process.env.VESUNA_JOB_ID,',
    '    requestId: process.env.VESUNA_REQUEST_ID,',
    "    provider: 'data-api', tool: 'lookup', label: 'Account lookup', maxMicros: '1000',",
    '  },',
    "  description: 'Look up one account by reference.',",
    '  schema: z.object({ reference: z.string() }).strict(),',
    '  execute: async ({ reference }) => {',
    '    const result = await yourBackend.lookup(reference);',
    '    return { providerRequestId: result.id, chargedMicros: String(result.costMicros), output: result.summary };',
    '  },',
    '});',
    usage,
    '```',
    '',
    'Replace yourBackend.lookup with your provider call. Pass tools to your agent. Each tool instance is for one logical step. Use a new request ID for a new step and the same ID for retries. Replays and budget denials skip the callback. Check uncertain outcomes against provider history before resolving the reservation. The wrapper covers the callback only. Model planning and other tools need their own budget checks.',
    '',
    'Use withBudget(budget, callback) for custom tools. A callback returns the same receipt as execute. One US dollar equals 1,000,000 microdollars.',
    '',
    '[Docs](https://vesuna.app/docs#frameworks) · [Examples](https://github.com/vesuna/vesuna/blob/main/docs/frameworks.md) · [Proof](https://vesuna.app/proof#workspace-records)',
    '',
  ];
  writeFileSync(resolve(dir, 'README.md'), readme.join('\n'));
  const packed = JSON.parse(execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', root], { cwd: dir, encoding: 'utf8' }))[0];
  if (
    packed.files.length !== 9 ||
    !packed.files.every((f: { path: string }) => /^(?:(?:adapter|budget|index)\.(?:js|d\.ts)|LICENSE|README\.md|package\.json)$/.test(f.path))
  )
    throw Error('Unexpected contents');
  console.log(packed.filename, packed.size, packed.integrity);
}
