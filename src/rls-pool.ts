import pg from 'pg';
import { TENANT_SETTING } from './config.ts';
import { getCurrentTenantId } from './tenant-context.ts';

const SET_FOR_SESSION = `SELECT set_config('${TENANT_SETTING}', $1, false)`;
const SET_FOR_TRANSACTION = `SELECT set_config('${TENANT_SETTING}', $1, true)`;

// Pool that writes the tenant from the async context into the connection it
// hands out, before any query runs. Every checkout overwrites the value, so a
// connection never carries the previous tenant into the next use.
// Costs one extra round trip per checkout.
export class RlsPool extends pg.Pool {
  connect(callback?: any): any {
    if (typeof callback === 'function') {
      return super.connect((error, client, release) => {
        if (error || !client) return callback(error, client, release);
        client.query(SET_FOR_SESSION, [getCurrentTenantId()]).then(
          () => callback(undefined, client, release),
          (failure: Error) => {
            release(failure);
            callback(failure);
          },
        );
      });
    }

    return (async () => {
      const client = await super.connect();
      try {
        await client.query(SET_FOR_SESSION, [getCurrentTenantId()]);
        return client;
      } catch (error) {
        client.release(error instanceof Error ? error : new Error(String(error)));
        throw error;
      }
    })();
  }

  query(...args: any[]): any {
    const last = args[args.length - 1];
    const callback = typeof last === 'function' ? args.pop() : undefined;

    const run = (async () => {
      const client: any = await this.connect();
      try {
        return await client.query(...args);
      } finally {
        client.release();
      }
    })();

    if (!callback) return run;
    run.then(
      (result) => callback(undefined, result),
      (error) => callback(error),
    );
  }
}

type RawQueryClient = {
  $queryRawUnsafe(query: string, ...values: unknown[]): Promise<unknown>;
};

// First statement of an interactive transaction. It sets the tenant on the
// pinned connection for the transaction only, without depending on where the
// query engine acquired that connection.
export function setTenantInTransaction(
  tx: RawQueryClient,
  tenantId: string = getCurrentTenantId(),
): Promise<unknown> {
  return tx.$queryRawUnsafe(SET_FOR_TRANSACTION, tenantId);
}
