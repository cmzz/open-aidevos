import { buildControlPlaneApp } from './app.js';

const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 4100);
const app = buildControlPlaneApp();

await app.listen({ host, port });
console.log(`[control-plane] listening on http://${host}:${port}`);
