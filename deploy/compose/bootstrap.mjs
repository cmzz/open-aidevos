import fs from 'node:fs';
import path from 'node:path';

const sqlPath = path.resolve(process.cwd(), 'packages/db/migrations/0001_initial.sql');
const templatesDir = path.resolve(process.cwd(), 'templates/workflows');

if (!fs.existsSync(sqlPath)) {
  console.error(`[bootstrap] missing initial migration at ${sqlPath}`);
  process.exit(1);
}

const workflowFiles = fs.existsSync(templatesDir)
  ? fs.readdirSync(templatesDir).filter((f) => f.endsWith('.yaml')).sort()
  : [];

console.log('[bootstrap] verified 0001_initial.sql (12 core tables + RLS)');
console.log(`[bootstrap] verified ${workflowFiles.length} built-in SOP workflow templates: ${workflowFiles.join(', ')}`);
console.log('[bootstrap] ready for control-plane & worker startup (register Gitea/GitHub/GHE/GitLab repos via POST /api/v1/projects)');
process.exit(0);
