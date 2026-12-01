# prisma-rls-kit

Tenant isolation for Prisma on PostgreSQL, enforced by the database with Row Level
Security (RLS) instead of by remembering a `where` on every query.

Prisma has no built-in support for RLS. This kit is the small amount of code that
closes the gap: under 300 lines of TypeScript you copy into your project and own.
It is not an npm package.

It was extracted from the multi-tenant platform behind [Nibel](https://www.nibel.com.br),
where this design runs in production.

## What you get

| File | What it does |
|---|---|
| `src/config.ts` | The names to adapt: tenant field, session setting, policy name, models to leave out |
| `src/policies.ts`, `src/cli.ts` | Reads your Prisma schema and writes the policy SQL for every model that has the tenant field; checks that no tenant table was left without one |
| `src/tenant-context.ts` | Carries the current tenant through async code with `AsyncLocalStorage` |
| `src/rls-pool.ts` | A `pg.Pool` that writes the tenant into each connection before Prisma uses it |

## How it works

1. Every tenant table gets one policy. A row is visible or writable only when its
   tenant column equals the session setting `app.current_tenant`.
2. The tenant of the current request lives in `AsyncLocalStorage`, so no function
   has to receive it as an argument.
3. Prisma talks to Postgres through `RlsPool`. On every checkout the pool runs
   `set_config('app.current_tenant', <tenant>)` on that connection, so the policy
   and the query always agree on who is asking.

With no tenant in context the setting is empty and the policies hide every tenant
row. A forgotten context returns nothing instead of returning another customer's
data.

## Setup

Requires Node.js 22.18 or newer (the files run as TypeScript without a build step),
Prisma 7 with `@prisma/adapter-pg`, and PostgreSQL.

1. Copy `src/` into your project and adjust `src/config.ts`.
2. Put the generated SQL in a migration and apply it:

   ```sh
   mkdir prisma/migrations/20260102000000_tenant_rls
   node src/cli.ts generate > prisma/migrations/20260102000000_tenant_rls/migration.sql
   npx prisma migrate deploy
   ```

   `generate` only prints tables that no migration protects yet, so the same
   commands work later for each new tenant table. The folder can also come from
   `prisma migrate dev --create-only`.

3. Build the Prisma client on top of the pool:

   ```ts
   import { PrismaPg } from '@prisma/adapter-pg';
   import { PrismaClient } from './generated/client.ts';
   import { RlsPool } from './rls-pool.ts';

   const pool = new RlsPool({ connectionString: process.env.DATABASE_URL });
   export const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
   ```

4. Add the check to CI. It exits with 1 when a model has the tenant field and no
   migration gives its table a policy:

   ```sh
   node src/cli.ts check
   ```

## Using it

**In a request**, set the tenant once, after authentication, from a trusted source
such as the session. In NestJS this is an interceptor; in Express, a middleware:

```ts
app.use((req, _res, next) => {
  enterTenantContext(req.user.tenantId);
  next();
});
```

**Outside a request** (webhooks, queue consumers, crons, sockets) there is no
context until you create one:

```ts
await runWithTenant(event.tenantId, () => handleEvent(event));
```

**System code** that really has to cross tenants says so explicitly:

```ts
const total = await runAsSystem(() => prisma.invoice.count());
```

**Interactive transactions** can set the tenant as their first statement. This is
needed when the tenant changes during the flow, for example a signup that creates
the tenant and then writes its first rows:

```ts
await prisma.$transaction(async (tx) => {
  await setTenantInTransaction(tx, newTenant.id);
  await tx.invoice.create({ data });
});
```

**Global rows.** A row whose tenant column is `NULL` is readable by every tenant
and writable only by system code. Use it for shared defaults, or make the column
required if you do not want the concept.

## Things that will bite you

- **The database role decides everything.** A superuser, or a role with
  `BYPASSRLS`, ignores every policy. The application must connect with an ordinary
  role. The policies use `FORCE ROW LEVEL SECURITY` because otherwise the table
  owner, which is usually the role that ran the migrations, is also exempt.
- **Prisma queries are lazy.** `prisma.user.findMany()` does nothing until it is
  awaited. If you write your own `AsyncLocalStorage.run(store, callback)` with a
  sync callback that returns the query, the query starts after `run` has already
  returned and reads no tenant. `runWithTenant` and `runAsSystem` avoid this by
  resolving the work inside an async callback. Measured with Prisma 7.10 on
  Node.js 22: the sync form read zero rows, the async form read the tenant's rows.
- **Code outside a request has no tenant.** The symptom is a "not found" for a row
  that exists, or an insert rejected with error `42501`. Every new webhook, cron,
  consumer and public endpoint has to choose `runWithTenant` or `runAsSystem`.
- **Data migrations are subject to the policies too**, when the migration role is
  an ordinary one. A migration that inserts or updates tenant rows has to start
  with `SELECT set_config('app.current_tenant', '*', false);`.
- **Transaction-mode connection poolers break it.** The setting is stored on the
  session, so PgBouncer in transaction mode can run the query on a different
  server connection than the one that received the tenant. Use session mode or a
  direct connection.
- **Run development and tests with the same role and policies as production.** If
  RLS is off locally, a missing context only shows up after deploy.
- **Unique and foreign key checks see every tenant.** PostgreSQL does not apply
  row security to them, so a unique violation can reveal that a value exists in
  another tenant. Include the tenant column in unique constraints.
- **The bypass value is a sentinel, not a secret.** `*` must never be a valid
  tenant id, and the tenant id must never be taken from user input.

## Tests

```sh
npm install
npm run generate:example
DATABASE_URL=postgresql://app@localhost:5432/kit npm test
```

`DATABASE_URL` must point to a role without `SUPERUSER` or `BYPASSRLS`; the tests
refuse to run otherwise. Without `DATABASE_URL` only the tests that need no
database run.

The suite covers the generated policy on text, uuid and integer tenant columns, a
real Prisma client on a pool of two connections shared by concurrent tenants,
interactive transactions, the fail-closed case and the system context. Last run
against Prisma 7.10.1, pg 8.23, PostgreSQL 15 and Node.js 22.23.

## Limits

- One tenant column per table, with the same field name in every model.
- Tables in the default schema only. `@@schema` is not read.
- The coverage check looks for the policy in migration files. It does not inspect
  the live database, and it does not notice a later migration that removes one.
- One extra round trip per connection checkout.

## License

MIT
