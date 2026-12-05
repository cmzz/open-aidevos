import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createObjectStoreFromEnv,
  FileSystemObjectStore,
  resolveS3ObjectStoreConfigFromEnv,
  S3CompatibleObjectStore,
} from './object-store.js';

describe('012 ObjectStore (FileSystem + S3/MinIO SigV4)', () => {
  it('stores and verifies SHA-256 digests on FileSystemObjectStore fail-closed', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-obj-'));
    try {
      const store = new FileSystemObjectStore(tmp);
      const ref = await store.putJson('evidence/r1/g1/approval.json', { approvedBy: 'alice@corp.internal' });
      expect(ref.uri.startsWith('file://')).toBe(true);
      const loaded = await store.getJson<{ approvedBy: string }>(ref.uri, ref.sha256);
      expect(loaded.approvedBy).toBe('alice@corp.internal');

      // Tampering on disk fails closed
      fs.writeFileSync(ref.uri.slice('file://'.length), '{"approvedBy":"mallory"}');
      await expect(store.getJson(ref.uri, ref.sha256)).rejects.toThrow(/digest mismatch/i);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects out-of-root URIs and symlink escapes fail-closed', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-obj-escape-'));
    try {
      const storeRoot = path.join(tmp, 'store');
      const outsidePath = path.join(tmp, 'outside.json');
      const symlinkPath = path.join(storeRoot, 'escape.json');
      fs.writeFileSync(outsidePath, '{"approvedBy":"mallory"}');
      const store = new FileSystemObjectStore(storeRoot);
      fs.symlinkSync(outsidePath, symlinkPath);

      await expect(store.getBytes(`file://${outsidePath}`)).rejects.toThrow(
        `ObjectStore path escape blocked: file://${outsidePath}`,
      );
      await expect(store.getBytes(`file://${symlinkPath}`)).rejects.toThrow(
        `ObjectStore path escape blocked: file://${symlinkPath}`,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('signs SigV4 requests and verifies SHA-256 on S3CompatibleObjectStore', async () => {
    const blobs = new Map<string, Buffer>();
    const s3 = new S3CompatibleObjectStore({
      endpoint: 'http://minio.internal:9000',
      bucket: 'aidevos-evidence',
      region: 'us-east-1',
      accessKeyId: 'minioadmin',
      secretAccessKey: 'miniosecret',
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        const key = String(url);
        const headers = new Headers(init?.headers);
        expect(headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 Credential=minioadmin\//);
        if (init?.method === 'PUT') {
          blobs.set(key, Buffer.from(init.body as Uint8Array));
          return new Response(null, { status: 200 });
        }
        const data = blobs.get(key);
        if (!data) return new Response('not found', { status: 404 });
        return new Response(new Uint8Array(data), { status: 200 });
      }) as typeof fetch,
    });

    const ref = await s3.putJson('attestations/r1-g1.json', { headSha: 'a'.repeat(40) });
    expect(ref.uri).toBe('s3://aidevos-evidence/attestations/r1-g1.json');
    const out = await s3.getJson<{ headSha: string }>(ref.uri, ref.sha256);
    expect(out.headSha).toBe('a'.repeat(40));
  });

  it('prefers OBJECT_STORE_* and falls back to legacy S3_* configuration', () => {
    expect(
      resolveS3ObjectStoreConfigFromEnv({
        OBJECT_STORE_ENDPOINT: 'http://object-store.internal:9000',
        OBJECT_STORE_BUCKET: 'object-store-bucket',
        OBJECT_STORE_REGION: 'eu-central-1',
        OBJECT_STORE_ACCESS_KEY: 'object-access',
        OBJECT_STORE_SECRET_KEY: 'object-secret',
        S3_ENDPOINT: 'http://legacy.internal:9000',
        S3_BUCKET: 'legacy-bucket',
        S3_REGION: 'us-west-2',
        S3_ACCESS_KEY_ID: 'legacy-access',
        S3_SECRET_ACCESS_KEY: 'legacy-secret',
      }),
    ).toEqual({
      endpoint: 'http://object-store.internal:9000',
      bucket: 'object-store-bucket',
      region: 'eu-central-1',
      accessKeyId: 'object-access',
      secretAccessKey: 'object-secret',
    });

    expect(
      resolveS3ObjectStoreConfigFromEnv({
        S3_ENDPOINT: 'http://legacy.internal:9000',
        S3_BUCKET: 'legacy-bucket',
        S3_REGION: 'us-west-2',
        S3_ACCESS_KEY_ID: 'legacy-access',
        S3_SECRET_ACCESS_KEY: 'legacy-secret',
      }),
    ).toEqual({
      endpoint: 'http://legacy.internal:9000',
      bucket: 'legacy-bucket',
      region: 'us-west-2',
      accessKeyId: 'legacy-access',
      secretAccessKey: 'legacy-secret',
    });
  });

  it('fails closed when explicit S3 mode has incomplete configuration', () => {
    expect(() =>
      resolveS3ObjectStoreConfigFromEnv({
        OBJECT_STORE_MODE: 's3',
        OBJECT_STORE_ENDPOINT: 'http://object-store.internal:9000',
        OBJECT_STORE_BUCKET: 'object-store-bucket',
      }),
    ).toThrow(
      'S3 object store mode requires endpoint, bucket, access key, and secret key',
    );
  });

  it('always honors explicit filesystem mode even when S3 variables exist', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-obj-mode-'));
    try {
      const store = createObjectStoreFromEnv(root, {
        OBJECT_STORE_MODE: 'filesystem',
        OBJECT_STORE_ENDPOINT: 'http://object-store.internal:9000',
        OBJECT_STORE_BUCKET: 'object-store-bucket',
        OBJECT_STORE_ACCESS_KEY: 'object-access',
        OBJECT_STORE_SECRET_KEY: 'object-secret',
      });
      expect(store).toBeInstanceOf(FileSystemObjectStore);
      expect(store.kind).toBe('filesystem');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('creates an S3 store from the shared validated env parser', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-obj-s3-mode-'));
    try {
      const store = createObjectStoreFromEnv(root, {
        OBJECT_STORE_MODE: 's3',
        OBJECT_STORE_ENDPOINT: 'http://object-store.internal:9000',
        OBJECT_STORE_BUCKET: 'object-store-bucket',
        OBJECT_STORE_REGION: 'eu-central-1',
        OBJECT_STORE_ACCESS_KEY: 'object-access',
        OBJECT_STORE_SECRET_KEY: 'object-secret',
      });
      expect(store).toBeInstanceOf(S3CompatibleObjectStore);
      expect(store.kind).toBe('s3');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
