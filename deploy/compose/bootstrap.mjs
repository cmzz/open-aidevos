import fs from 'node:fs';
import path from 'node:path';

const sqlPath = path.resolve(process.cwd(), 'packages/db/migrations/0001_initial.sql');
if (!fs.existsSync(sqlPath)) {
  console.error(`[bootstrap] missing initial migration at ${sqlPath}`);
  process.exit(1);
}

console.log('[bootstrap] verified 0001_initial.sql presence');
console.log('[bootstrap] run `pnpm db:migrate` from control-plane/db to apply schema and seed local org');
process.exit(0);
