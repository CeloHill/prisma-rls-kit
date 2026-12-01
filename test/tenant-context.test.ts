import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BYPASS, NO_TENANT } from '../src/config.ts';
import {
  enterTenantContext,
  getCurrentTenantId,
  runAsSystem,
  runWithTenant,
} from '../src/tenant-context.ts';

test('does not leak the tenant to the caller', async () => {
  assert.equal(getCurrentTenantId(), NO_TENANT);
  await runWithTenant('tenant-a', async () => {
    assert.equal(getCurrentTenantId(), 'tenant-a');
  });
  assert.equal(getCurrentTenantId(), NO_TENANT);
});

test('keeps the tenant for work resumed from an outside context', async () => {
  let release = () => {};
  const outside = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen = await runWithTenant('tenant-b', async () => {
    release();
    await outside;
    return getCurrentTenantId();
  });
  assert.equal(seen, 'tenant-b');
});

test('nests a tenant block inside a system block', async () => {
  await runAsSystem(async () => {
    assert.equal(getCurrentTenantId(), BYPASS);
    await runWithTenant('tenant-c', async () => {
      assert.equal(getCurrentTenantId(), 'tenant-c');
    });
    assert.equal(getCurrentTenantId(), BYPASS);
  });
});

test('keeps concurrent blocks apart', async () => {
  const tenants = Array.from({ length: 50 }, (_, index) => `tenant-${index}`);
  const seen = await Promise.all(
    tenants.map((tenant) =>
      runWithTenant(tenant, async () => {
        await new Promise((resolve) => setImmediate(resolve));
        return getCurrentTenantId();
      }),
    ),
  );
  assert.deepEqual(seen, tenants);
});

test('a request handler keeps the tenant it entered', async () => {
  const seen = await new Promise((resolve) => {
    setImmediate(async () => {
      enterTenantContext('tenant-d');
      await new Promise((next) => setImmediate(next));
      resolve(getCurrentTenantId());
    });
  });
  assert.equal(seen, 'tenant-d');
  assert.equal(getCurrentTenantId(), NO_TENANT);
});
