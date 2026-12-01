// Edit these to match your schema. Everything else reads from here.

// Prisma field that carries the tenant on every isolated model.
export const TENANT_FIELD = 'tenantId';

// Postgres session setting the policies read.
export const TENANT_SETTING = 'app.current_tenant';

export const POLICY_NAME = 'tenant_isolation';

// Value of TENANT_SETTING that lets system code see every tenant. It must never
// be a valid tenant id, and the tenant id must never come from user input.
export const BYPASS = '*';

// No tenant in context: the policies hide every tenant row (fail closed).
export const NO_TENANT = '';

// Models that have TENANT_FIELD but must stay readable before a tenant is known
// (login, tenant lookup by host, central logs). They get no policy.
export const UNISOLATED_MODELS: readonly string[] = [];
