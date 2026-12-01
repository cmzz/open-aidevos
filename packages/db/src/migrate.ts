import { createDbPool, runMigrations } from './index.js';

const pool = createDbPool();
try {
  const applied = await runMigrations(pool);
  console.log(
    applied.length > 0
      ? `[db:migrate] applied migrations: ${applied.join(', ')}`
      : '[db:migrate] database is up to date',
  );
} finally {
  await pool.end();
}
