import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  readSchema,
  tablesWithoutPolicy,
  tenantTables,
  upSql,
} from '../src/policies.ts';

const SCHEMA = `
model Tenant {
  id String @id
}

model Invoice {
  id       Int    @id
  tenantId String
}

model Order {
  id       Int    @id
  tenantId String @map("tenant_id") @db.Uuid
  // tenantId String (a comment must not count as a field)
  @@map("orders")
}

model Counter {
  id       Int @id
  tenantId Int
}
`;

test('finds the models that carry the tenant field', () => {
  assert.deepEqual(tenantTables(SCHEMA), [
    { model: 'Counter', table: 'Counter', column: 'tenantId', castToText: true },
    { model: 'Invoice', table: 'Invoice', column: 'tenantId', castToText: false },
    { model: 'Order', table: 'orders', column: 'tenant_id', castToText: true },
  ]);
});

test('compares non-text tenant columns as text', () => {
  const [counter, invoice] = tenantTables(SCHEMA);
  assert.match(upSql(counter), /"tenantId"::text = current_setting/);
  assert.doesNotMatch(upSql(invoice), /::text/);
});

test('reports only the tables no migration protects', () => {
  const migrations = mkdtempSync(join(tmpdir(), 'rls-kit-'));
  assert.equal(tablesWithoutPolicy(SCHEMA, migrations).length, 3);

  const [, invoice] = tenantTables(SCHEMA);
  mkdirSync(join(migrations, '0001_rls'));
  writeFileSync(join(migrations, '0001_rls', 'migration.sql'), upSql(invoice));

  const missing = tablesWithoutPolicy(SCHEMA, migrations);
  assert.deepEqual(missing.map(({ table }) => table), ['Counter', 'orders']);
});

test('reads a folder of schema files', () => {
  const [note] = tenantTables(readSchema('example/prisma'));
  assert.equal(note.table, 'Note');
});
