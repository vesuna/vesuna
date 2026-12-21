import { parseArgs } from 'node:util';
import { issueToken } from './api/auth.ts';
import { LedgerError } from './core/errors.ts';
import type { Role } from './core/types.ts';
import type { Db } from './ledger/db.ts';
import { schemaVersion, UniqueViolation } from './ledger/db.ts';
import { createWorkspace } from './ledger/ledger.ts';
import { connect } from './ledger/node-db.ts';

export const ADMIN_USAGE = `Usage:
  node src/admin.ts migrate
  node src/admin.ts workspace-create --id <id> --name <name> --owner <actor> [--operator <actor>]
  node src/admin.ts token-issue --workspace <id> --actor <actor>

Run it where DATABASE_PATH points at the target database file. A token is printed once and only its hash is stored.`;

const ID = /^[a-z0-9][a-z0-9-]{1,62}$/;

/** Operator tasks that have no HTTP route on purpose: creating a workspace and handing out its first tokens. */
export async function runAdmin(argv: string[], db: Db, print: (line: string) => void): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command === 'migrate') {
      print(`schema version ${await schemaVersion(db)}`);
      return 0;
    }
    if (command === 'workspace-create') {
      const { values } = parseArgs({
        args: rest,
        options: { id: { type: 'string' }, name: { type: 'string' }, owner: { type: 'string' }, operator: { type: 'string' } },
      });
      if (!values.id || !values.name || !values.owner) return usage(print);
      for (const value of [values.id, values.owner, values.operator]) {
        if (value !== undefined && !ID.test(value)) {
          print('Ids are lowercase letters, digits and hyphens, 2 to 63 characters.');
          return 2;
        }
      }
      const members: { actorId: string; role: Role }[] = [{ actorId: values.owner, role: 'owner' }];
      if (values.operator) members.push({ actorId: values.operator, role: 'operator' });
      await createWorkspace(db, { id: values.id, name: values.name, members });
      print(`workspace ${values.id} created with ${members.length} member(s)`);
      return 0;
    }
    if (command === 'token-issue') {
      const { values } = parseArgs({ args: rest, options: { workspace: { type: 'string' }, actor: { type: 'string' } } });
      if (!values.workspace || !values.actor) return usage(print);
      print(await issueToken(db, { workspaceId: values.workspace, actorId: values.actor }));
      return 0;
    }
  } catch (error) {
    if (error instanceof LedgerError) {
      print(`Refused: ${error.reason}`);
      return 1;
    }
    if (error instanceof TypeError && 'code' in error) return usage(print);
    if (error instanceof UniqueViolation) {
      print('Refused: that workspace id already exists.');
      return 1;
    }
    throw error;
  }
  return usage(print);
}

function usage(print: (line: string) => void): number {
  print(ADMIN_USAGE);
  return 2;
}

if (import.meta.main) {
  const databasePath = process.env.DATABASE_PATH;
  if (!databasePath) {
    console.error('DATABASE_PATH is not set.');
    process.exit(2);
  }
  const { db } = connect(databasePath);
  try {
    process.exitCode = await runAdmin(process.argv.slice(2), db, (line) => console.log(line));
  } finally {
    await db.end();
  }
}
