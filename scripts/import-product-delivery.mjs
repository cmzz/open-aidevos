#!/usr/bin/env node
/**
 * Lossless import utility for migrating exported product delivery packages
 * into aidevos-open via POST /api/v1/packages/upload with source='import'.
 *
 * Usage:
 *   AIDEVOS_URL=http://127.0.0.1:14100 AIDEVOS_TOKEN=aid_pat_... \
 *     node scripts/import-product-delivery.mjs <productId> <export-dir>
 */
import fs from 'node:fs';
import path from 'node:path';

const [productId, exportDir] = process.argv.slice(2);
if (!productId || !exportDir) {
  console.error('Usage: node scripts/import-product-delivery.mjs <productId> <export-dir>');
  process.exit(1);
}

const baseUrl = (process.env.AIDEVOS_URL ?? 'http://127.0.0.1:14100').replace(/\/+$/, '');
const token = process.env.AIDEVOS_TOKEN ?? '';

const manifestPath = path.join(exportDir, 'manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error(`manifest.json not found in ${exportDir}`);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const files = [];
for (const rel of manifest.files ?? []) {
  const full = path.join(exportDir, rel);
  if (!fs.existsSync(full)) continue;
  const buf = fs.readFileSync(full);
  files.push({
    path: rel,
    kind: rel.endsWith('.html') ? 'demo_html' : rel.endsWith('.md') ? 'prd' : 'asset',
    contentBase64: buf.toString('base64'),
  });
}

const res = await fetch(`${baseUrl}/api/v1/packages/upload`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    ...(token ? { authorization: `Bearer ${token}` } : { 'x-dev-role': 'owner' }),
  },
  body: JSON.stringify({
    productId,
    slug: manifest.slug,
    title: manifest.title ?? manifest.slug,
    versionLabel: manifest.version ?? 'v1.0',
    requestId: manifest.requestId ?? `import-${manifest.slug}-${Date.now()}`,
    entryPrdPath: manifest.prd ?? 'prd.md',
    entryDemoPath: manifest.demos?.[0] ?? undefined,
    changeSummary: manifest.change?.summary ?? 'Imported from exported delivery package',
    changeReason: manifest.change?.reason ?? 'Historical migration',
    source: 'import',
    files,
  }),
});

const out = await res.json();
if (!res.ok) {
  console.error('Import failed:', JSON.stringify(out, null, 2));
  process.exit(1);
}
console.log(JSON.stringify(out, null, 2));
