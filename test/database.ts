import pg from 'pg';

export const DATABASE_URL = process.env.DATABASE_URL;

export const SKIP_WITHOUT_DATABASE = DATABASE_URL
  ? false
  : 'set DATABASE_URL to run the database tests';

// A superuser or a role with BYPASSRLS ignores every policy, so the tests
// would pass or fail for the wrong reason.
export async function assertRoleObeysRls(client: pg.ClientBase): Promise<void> {
  const { rows } = await client.query(
    'SELECT rolsuper OR rolbypassrls AS exempt FROM pg_roles WHERE rolname = current_user',
  );
  if (rows[0].exempt)
    throw new Error('DATABASE_URL must use a role without SUPERUSER or BYPASSRLS');
}
