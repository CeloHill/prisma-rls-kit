import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { BYPASS, NO_TENANT, TENANT_SETTING } from '../src/config.ts';
import { upSql } from '../src/policies.ts';
import {
  assertRoleObeysRls,
  DATABASE_URL,
  SKIP_WITHOUT_DATABASE,
} from './database.ts';

// Temporary tables only: nothing outlives the connection.
const TENANT_A = '11111111-1111-1111-1111-111111111111';
const TENANT_B = '22222222-2222-2222-2222-222222222222';
const COLUMNS = [
  { type: 'text', castToText: false, a: TENANT_A, b: TENANT_B },
  { type: 'uuid', castToText: true, a: TENANT_A, b: TENANT_B },
  { type: 'integer', castToText: true, a: '1', b: '2' },
];

const client = new pg.Client({ connectionString: DATABASE_URL });
const setTenant = (tenant: string) =>
  client.query(`SELECT set_config('${TENANT_SETTING}', $1, false)`, [tenant]);

before(async () => {
  if (SKIP_WITHOUT_DATABASE) return;
  await client.connect();
  await assertRoleObeysRls(client);
});

after(async () => {
  if (!SKIP_WITHOUT_DATABASE) await client.end();
});

for (const { type, castToText, a, b } of COLUMNS) {
  test(`policy isolates a ${type} tenant column`, { skip: SKIP_WITHOUT_DATABASE }, async () => {
    const table = `rls_kit_${type}`;
    const count = async () =>
      (await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;

    await client.query(
      `CREATE TEMP TABLE ${table} (id serial PRIMARY KEY, "tenantId" ${type})`,
    );
    await client.query(
      upSql({ model: table, table, column: 'tenantId', castToText }),
    );

    await setTenant(BYPASS);
    await client.query(
      `INSERT INTO ${table} ("tenantId") VALUES ($1), ($1), ($2), (NULL)`,
      [a, b],
    );

    await setTenant(a);
    assert.equal(await count(), 3, 'tenant A sees its 2 rows and the global row');

    await setTenant(b);
    assert.equal(await count(), 2, 'tenant B sees its row and the global row');
    await assert.rejects(
      client.query(`INSERT INTO ${table} ("tenantId") VALUES ($1)`, [a]),
      /row-level security/,
      'tenant B cannot write a row for tenant A',
    );
    await assert.rejects(
      client.query(`INSERT INTO ${table} ("tenantId") VALUES (NULL)`),
      /row-level security/,
      'a tenant cannot write a global row',
    );
    const { rowCount } = await client.query(
      `UPDATE ${table} SET "tenantId" = $1 WHERE "tenantId" = $2`,
      [b, a],
    );
    assert.equal(rowCount, 0, 'tenant B cannot take over rows of tenant A');

    await setTenant(NO_TENANT);
    assert.equal(await count(), 1, 'no tenant sees only the global row');

    await client.query(`RESET ${TENANT_SETTING}`);
    assert.equal(await count(), 1, 'an unset setting also fails closed');

    await setTenant(BYPASS);
    assert.equal(await count(), 4, 'the bypass sees every row');
  });
}
