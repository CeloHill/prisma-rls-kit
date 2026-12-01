import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  BYPASS,
  POLICY_NAME,
  TENANT_FIELD,
  TENANT_SETTING,
  UNISOLATED_MODELS,
} from './config.ts';

export type TenantTable = {
  model: string;
  table: string;
  column: string;
  // Non-text tenant columns (Int, @db.Uuid) are compared as text, because the
  // setting is text and the bypass value would not cast to the column type.
  castToText: boolean;
};

const MODEL_BLOCK = /^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm;
const TENANT_FIELD_LINE = new RegExp(
  `^[ \\t]*${TENANT_FIELD}[ \\t]+(\\w+)(.*)$`,
  'm',
);
const MIGRATION_FILE = 'migration.sql';
const FORCED_TABLE =
  /ALTER TABLE\s+(?:"?\w+"?\.)?"?(\w+)"?\s+FORCE ROW LEVEL SECURITY/gi;

function mappedName(source: string, attribute: string): string | undefined {
  const pattern = new RegExp(`${attribute}\\(\\s*(?:name:\\s*)?"([^"]+)"`);
  return source.match(pattern)?.[1];
}

export function tenantTables(schema: string): TenantTable[] {
  const tables: TenantTable[] = [];
  for (const [, model, body] of schema.matchAll(MODEL_BLOCK)) {
    const field = body.match(TENANT_FIELD_LINE);
    if (!field || UNISOLATED_MODELS.includes(model)) continue;
    const [, type, attributes] = field;
    tables.push({
      model,
      table: mappedName(body, '@@map') ?? model,
      column: mappedName(attributes, '@map') ?? TENANT_FIELD,
      castToText: type !== 'String' || attributes.includes('@db.Uuid'),
    });
  }
  return tables.sort((a, b) => a.table.localeCompare(b.table));
}

// Accepts a single schema file or a folder of .prisma files (multi-file schema).
export function readSchema(path: string): string {
  if (statSync(path).isFile()) return readFileSync(path, 'utf8');
  return readdirSync(path, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.prisma'))
    .sort()
    .map((file) => readFileSync(join(path, file), 'utf8'))
    .join('\n');
}

export function upSql({ table, column, castToText }: TenantTable): string {
  const setting = `current_setting('${TENANT_SETTING}', true)`;
  const tenant = castToText ? `"${column}"::text` : `"${column}"`;
  return `ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ${POLICY_NAME} ON "${table}";
CREATE POLICY ${POLICY_NAME} ON "${table}"
  USING (
    ${setting} = '${BYPASS}'
    OR ${tenant} = ${setting}
    OR "${column}" IS NULL
  )
  WITH CHECK (
    ${setting} = '${BYPASS}'
    OR ${tenant} = ${setting}
  );`;
}

export function downSql({ table }: TenantTable): string {
  return `ALTER TABLE "${table}" NO FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ${POLICY_NAME} ON "${table}";
ALTER TABLE "${table}" DISABLE ROW LEVEL SECURITY;`;
}

export function tablesForcedByMigrations(migrationsDir: string): Set<string> {
  const forced = new Set<string>();
  if (!existsSync(migrationsDir)) return forced;
  for (const entry of readdirSync(migrationsDir, { withFileTypes: true })) {
    const file = join(migrationsDir, entry.name, MIGRATION_FILE);
    if (!entry.isDirectory() || !existsSync(file)) continue;
    for (const [, table] of readFileSync(file, 'utf8').matchAll(FORCED_TABLE))
      forced.add(table);
  }
  return forced;
}

export function tablesWithoutPolicy(
  schema: string,
  migrationsDir: string,
): TenantTable[] {
  const forced = tablesForcedByMigrations(migrationsDir);
  return tenantTables(schema).filter(({ table }) => !forced.has(table));
}
