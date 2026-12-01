import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../example/generated/client.ts';
import { readSchema, tenantTables, upSql } from '../src/policies.ts';
import { RlsPool, setTenantInTransaction } from '../src/rls-pool.ts';
import { runAsSystem, runWithTenant } from '../src/tenant-context.ts';
import {
  assertRoleObeysRls,
  DATABASE_URL,
  SKIP_WITHOUT_DATABASE,
} from './database.ts';

// Small on purpose: connections are reused across tenants all the time.
const POOL_SIZE = 2;
const CONCURRENT_READS = 40;
const options = { skip: SKIP_WITHOUT_DATABASE };

const pool = new RlsPool({ connectionString: DATABASE_URL, max: POOL_SIZE });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
const bodies = async () =>
  (await prisma.note.findMany({ orderBy: { id: 'asc' } })).map((note) => note.body);

before(async () => {
  if (SKIP_WITHOUT_DATABASE) return;
  const client = await pool.connect();
  try {
    await assertRoleObeysRls(client);
    await client.query(`
      DROP TABLE IF EXISTS "Note";
      CREATE TABLE "Note" (id serial PRIMARY KEY, "tenantId" text, body text NOT NULL);
    `);
    for (const table of tenantTables(readSchema('example/prisma')))
      await client.query(upSql(table));
  } finally {
    client.release();
  }
  await runAsSystem(() =>
    prisma.note.createMany({
      data: [
        { tenantId: 'a', body: 'a1' },
        { tenantId: 'a', body: 'a2' },
        { tenantId: 'b', body: 'b1' },
        { tenantId: null, body: 'global' },
      ],
    }),
  );
});

after(async () => {
  if (SKIP_WITHOUT_DATABASE) return;
  await pool.query('DROP TABLE IF EXISTS "Note"');
  await prisma.$disconnect();
});

test('a query sees its tenant and the global rows', options, async () => {
  assert.deepEqual(await runWithTenant('a', bodies), ['a1', 'a2', 'global']);
  assert.deepEqual(await runWithTenant('b', bodies), ['b1', 'global']);
});

test('a query returned without await still runs in its tenant', options, async () => {
  assert.equal(await runWithTenant('a', () => prisma.note.count()), 3);
});

test('no tenant in context fails closed', options, async () => {
  assert.deepEqual(await bodies(), ['global']);
  await assert.rejects(
    prisma.note.create({ data: { tenantId: 'a', body: 'orphan' } }),
    /row-level security/,
  );
});

test('a tenant cannot write for another tenant', options, async () => {
  await assert.rejects(
    runWithTenant('b', () =>
      prisma.note.create({ data: { tenantId: 'a', body: 'forged' } }),
    ),
    /row-level security/,
  );
});

test('concurrent tenants on shared connections stay apart', options, async () => {
  const tenants = Array.from({ length: CONCURRENT_READS }, (_, index) =>
    index % 2 ? 'a' : 'b',
  );
  const seen = await Promise.all(
    tenants.map((tenant) => runWithTenant(tenant, bodies)),
  );
  seen.forEach((rows, index) =>
    assert.deepEqual(
      rows,
      tenants[index] === 'a' ? ['a1', 'a2', 'global'] : ['b1', 'global'],
    ),
  );
  assert.deepEqual(await bodies(), ['global'], 'nothing is left on the pool');
});

test('an interactive transaction is scoped by its first statement', options, async () => {
  const rows = await runWithTenant('a', () =>
    prisma.$transaction(async (tx) => {
      await setTenantInTransaction(tx);
      await tx.note.create({ data: { tenantId: 'a', body: 'a3' } });
      return tx.note.findMany({ orderBy: { id: 'asc' } });
    }),
  );
  assert.deepEqual(
    rows.map((note) => note.body),
    ['a1', 'a2', 'global', 'a3'],
  );
  assert.deepEqual(await bodies(), ['global'], 'the transaction leaves no tenant behind');
});

test('the system context crosses tenants', options, async () => {
  assert.equal(await runAsSystem(() => prisma.note.count()), 5);
});
