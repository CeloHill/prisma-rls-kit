import { parseArgs } from 'node:util';
import {
  downSql,
  readSchema,
  tablesWithoutPolicy,
  tenantTables,
  upSql,
} from './policies.ts';

const USAGE = `Usage: node src/cli.ts <command> [--schema prisma] [--migrations prisma/migrations]

  generate        SQL for tenant tables that no migration protects yet
  generate --all  SQL for every tenant table
  down            SQL that removes the policies from every tenant table
  check           exit 1 when a tenant table has no policy in the migrations
`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    schema: { type: 'string', default: 'prisma' },
    migrations: { type: 'string', default: 'prisma/migrations' },
    all: { type: 'boolean', default: false },
  },
});

const print = (blocks: string[]) =>
  process.stdout.write(blocks.length ? `${blocks.join('\n\n')}\n` : '');

const [command] = positionals;
if (!['generate', 'down', 'check'].includes(command)) {
  process.stderr.write(USAGE);
  process.exit(1);
}

const schema = readSchema(values.schema);
const missing = tablesWithoutPolicy(schema, values.migrations);

if (command === 'generate') {
  print((values.all ? tenantTables(schema) : missing).map(upSql));
} else if (command === 'down') {
  print(tenantTables(schema).map(downSql));
} else if (missing.length) {
  const names = missing.map(({ table }) => table).join(', ');
  process.stderr.write(`Tenant tables without an RLS policy: ${names}\n`);
  process.exitCode = 1;
}
