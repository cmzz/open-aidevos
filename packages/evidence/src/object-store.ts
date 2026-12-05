import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface StoredObjectRef {
  uri: string;
  sha256: string;
  sizeBytes: number;
}

export interface ObjectStore {
  readonly kind: 'filesystem' | 's3';
  putBytes(key: string, data: Buffer | string): Promise<StoredObjectRef>;
  putJson(key: string, payload: unknown): Promise<StoredObjectRef>;
  getBytes(uri: string, expectedSha256?: string): Promise<Buffer>;
  getJson<T = Record<string, unknown>>(uri: string, expectedSha256?: string): Promise<T>;
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sanitizeKey(key: string): string {
  const normalized = key.replace(/^\/+/, '').replace(/\.\.+/g, '_');
  if (!normalized || normalized.includes('\0')) {
    throw new Error(`Invalid object store key: ${key}`);
  }
  return normalized;
}

function isWithinRoot(target: string, root: string): boolean {
  return target === root || target.startsWith(root + path.sep);
}

/**
 * Content-addressed filesystem ObjectStore for local dev & Compose shared volumes.
 * Verifies SHA-256 on reads (fail-closed against tampering/corruption).
 */
export class FileSystemObjectStore implements ObjectStore {
  readonly kind = 'filesystem' as const;
  private readonly root: string;

  constructor(rootDir: string) {
    this.root = path.resolve(rootDir);
    fs.mkdirSync(this.root, { recursive: true });
  }

  async putBytes(key: string, data: Buffer | string): Promise<StoredObjectRef> {
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    const digest = sha256Hex(buf);
    const safeKey = sanitizeKey(key);
    const target = path.resolve(this.root, safeKey);
    if (!isWithinRoot(target, this.root)) {
      throw new Error(`ObjectStore path escape blocked: ${key}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, target);
    return {
      uri: `file://${target}`,
      sha256: digest,
      sizeBytes: buf.byteLength,
    };
  }

  async putJson(key: string, payload: unknown): Promise<StoredObjectRef> {
    return this.putBytes(key, JSON.stringify(payload));
  }

  async getBytes(uri: string, expectedSha256?: string): Promise<Buffer> {
    if (!uri.startsWith('file://')) {
      throw new Error(`FileSystemObjectStore cannot read non-file URI: ${uri}`);
    }
    const target = path.resolve(uri.slice('file://'.length));
    if (!isWithinRoot(target, this.root)) {
      throw new Error(`ObjectStore path escape blocked: ${uri}`);
    }
    if (!fs.existsSync(target)) {
      throw new Error(`Object not found at ${target}`);
    }
    const realRoot = fs.realpathSync(this.root);
    const realTarget = fs.realpathSync(target);
    if (!isWithinRoot(realTarget, realRoot)) {
      throw new Error(`ObjectStore path escape blocked: ${uri}`);
    }
    const buf = fs.readFileSync(target);
    if (expectedSha256) {
      const actual = sha256Hex(buf);
      if (actual !== expectedSha256) {
        throw new Error(`Object digest mismatch for ${uri}: expected ${expectedSha256}, got ${actual}`);
      }
    }
    return buf;
  }

  async getJson<T = Record<string, unknown>>(uri: string, expectedSha256?: string): Promise<T> {
    const buf = await this.getBytes(uri, expectedSha256);
    return JSON.parse(buf.toString('utf8')) as T;
  }
}

export interface S3ObjectStoreConfig {
  endpoint: string; // e.g. http://minio:9000 or https://s3.us-east-1.amazonaws.com
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  fetchImpl?: typeof fetch;
}

function hmac(key: Buffer | string, msg: string): Buffer {
  return crypto.createHmac('sha256', key).update(msg, 'utf8').digest();
}

function signAwsV4(input: {
  method: string;
  url: URL;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  payloadHash: string;
  now?: Date;
}): Record<string, string> {
  const now = input.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const canonicalHeaders = `host:${input.url.host}\nx-amz-content-sha256:${input.payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = [
    input.method,
    input.url.pathname,
    input.url.searchParams.toString(),
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join('\n');
  const credentialScope = `${dateStamp}/${input.region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    crypto.createHash('sha256').update(canonicalRequest, 'utf8').digest('hex'),
  ].join('\n');
  const kDate = hmac(`AWS4${input.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, input.region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  return {
    'x-amz-date': amzDate,
    'x-amz-content-sha256': input.payloadHash,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

/**
 * Zero-dependency S3 / MinIO ObjectStore using AWS SigV4 with fail-closed SHA-256 verification.
 */
export class S3CompatibleObjectStore implements ObjectStore {
  readonly kind = 's3' as const;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly config: S3ObjectStoreConfig) {
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  private objectUrl(key: string): URL {
    const base = this.config.endpoint.replace(/\/+$/, '');
    return new URL(`${base}/${this.config.bucket}/${sanitizeKey(key)}`);
  }

  async putBytes(key: string, data: Buffer | string): Promise<StoredObjectRef> {
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    const digest = sha256Hex(buf);
    const safeKey = sanitizeKey(key);
    const url = this.objectUrl(safeKey);
    const headers = signAwsV4({
      method: 'PUT',
      url,
      region: this.config.region,
      accessKeyId: this.config.accessKeyId,
      secretAccessKey: this.config.secretAccessKey,
      payloadHash: digest,
    });
    const res = await this.fetchImpl(url, {
      method: 'PUT',
      headers: { ...headers, 'content-type': 'application/octet-stream' },
      body: new Uint8Array(buf),
    });
    if (!res.ok) {
      throw new Error(`S3 PUT failed (${res.status}) for s3://${this.config.bucket}/${safeKey}`);
    }
    return {
      uri: `s3://${this.config.bucket}/${safeKey}`,
      sha256: digest,
      sizeBytes: buf.byteLength,
    };
  }

  async putJson(key: string, payload: unknown): Promise<StoredObjectRef> {
    return this.putBytes(key, JSON.stringify(payload));
  }

  async getBytes(uri: string, expectedSha256?: string): Promise<Buffer> {
    const prefix = `s3://${this.config.bucket}/`;
    if (!uri.startsWith(prefix)) {
      throw new Error(`S3CompatibleObjectStore URI bucket mismatch: ${uri}`);
    }
    const key = uri.slice(prefix.length);
    const url = this.objectUrl(key);
    const emptyHash = crypto.createHash('sha256').update('').digest('hex');
    const headers = signAwsV4({
      method: 'GET',
      url,
      region: this.config.region,
      accessKeyId: this.config.accessKeyId,
      secretAccessKey: this.config.secretAccessKey,
      payloadHash: emptyHash,
    });
    const res = await this.fetchImpl(url, { method: 'GET', headers });
    if (!res.ok) {
      throw new Error(`S3 GET failed (${res.status}) for ${uri}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (expectedSha256) {
      const actual = sha256Hex(buf);
      if (actual !== expectedSha256) {
        throw new Error(`S3 object digest mismatch for ${uri}: expected ${expectedSha256}, got ${actual}`);
      }
    }
    return buf;
  }

  async getJson<T = Record<string, unknown>>(uri: string, expectedSha256?: string): Promise<T> {
    const buf = await this.getBytes(uri, expectedSha256);
    return JSON.parse(buf.toString('utf8')) as T;
  }
}

export function createObjectStoreFromEnv(rootFallback: string): ObjectStore {
  if (
    process.env.S3_ENDPOINT &&
    process.env.S3_BUCKET &&
    process.env.S3_ACCESS_KEY_ID &&
    process.env.S3_SECRET_ACCESS_KEY
  ) {
    return new S3CompatibleObjectStore({
      endpoint: process.env.S3_ENDPOINT,
      bucket: process.env.S3_BUCKET,
      region: process.env.S3_REGION ?? 'us-east-1',
      accessKeyId: process.env.S3_ACCESS_KEY_ID,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
    });
  }
  return new FileSystemObjectStore(rootFallback);
}
