import { AsyncLocalStorage } from 'node:async_hooks';
import { BYPASS, NO_TENANT } from './config.ts';

type TenantStore = { tenantId: string };

const storage = new AsyncLocalStorage<TenantStore>();

export function getCurrentTenantId(): string {
  return storage.getStore()?.tenantId ?? NO_TENANT;
}

// For request middleware, where the handler cannot be wrapped in a callback.
// The store lasts for the rest of the request's async chain.
export function enterTenantContext(tenantId: string): void {
  storage.enterWith({ tenantId });
}

// The callback must be async. A Prisma query is a lazy thenable: it only runs
// when awaited. A sync callback would hand `() => prisma.user.findMany()` back
// out of `run` untouched, and the query would then start in the caller's
// context, with no tenant. Resolving it inside an async callback keeps it here.
function runInContext<T>(store: TenantStore, work: () => Promise<T>): Promise<T> {
  return storage.run(store, async () => work());
}

// Background work for a known tenant: webhooks after resolving the tenant,
// queue consumers, one iteration of a per-tenant cron.
export function runWithTenant<T>(
  tenantId: string,
  work: () => Promise<T>,
): Promise<T> {
  return runInContext({ tenantId }, work);
}

// Crosses tenant isolation. Use only when the tenant cannot be known yet (an
// opaque token, a sweep over every tenant), and give each use a reason.
export function runAsSystem<T>(work: () => Promise<T>): Promise<T> {
  return runInContext({ tenantId: BYPASS }, work);
}
