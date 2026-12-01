import crypto from 'node:crypto';
import type {
  AttestationPayload,
  Attestor,
  SignatureEnvelope,
} from '@aidevos-open/contracts';

function canonicalPayloadBytes(payload: AttestationPayload): Buffer {
  const stable = (value: unknown): string => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map((v) => stable(v)).join(',')}]`;
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`;
  };
  return Buffer.from(`${payload.headSha}:${payload.diffSha}:${stable(payload)}`, 'utf8');
}

export interface KmsSignerDelegate {
  signDigest(keyId: string, data: Buffer): Promise<Buffer>;
}

/**
 * Asymmetric ECDSA-P256-SHA256 Attestor with keyId rotation & explicit key revocation list.
 * Compatible with external KMS/HSM delegates (AWS KMS, Vault Transit, Cloud HSM).
 */
export class EcdsaKmsAttestor implements Attestor {
  private readonly activeKeyId: string;
  private readonly publicKeys: Map<string, string>;
  private readonly revokedKeyIds: Set<string>;
  private readonly signer: KmsSignerDelegate;

  constructor(options: {
    activeKeyId: string;
    publicKeys: Record<string, string>;
    revokedKeyIds?: string[];
    signer: KmsSignerDelegate;
  }) {
    if (!options.publicKeys[options.activeKeyId]) {
      throw new Error(`Active KMS keyId "${options.activeKeyId}" missing from publicKeys`);
    }
    this.activeKeyId = options.activeKeyId;
    this.publicKeys = new Map(Object.entries(options.publicKeys));
    this.revokedKeyIds = new Set(options.revokedKeyIds ?? []);
    this.signer = options.signer;
  }

  revokeKey(keyId: string): void {
    this.revokedKeyIds.add(keyId);
  }

  async sign(payload: AttestationPayload): Promise<SignatureEnvelope> {
    if (this.revokedKeyIds.has(this.activeKeyId)) {
      throw new Error(`Active KMS key "${this.activeKeyId}" has been revoked`);
    }
    const sigBuf = await this.signer.signDigest(this.activeKeyId, canonicalPayloadBytes(payload));
    return {
      version: 1,
      alg: 'ECDSA-P256-SHA256',
      keyId: this.activeKeyId,
      signature: sigBuf.toString('hex'),
    };
  }

  async verify(payload: AttestationPayload, envelope: SignatureEnvelope): Promise<boolean> {
    if (envelope.version !== 1 || envelope.alg !== 'ECDSA-P256-SHA256') {
      return false;
    }
    if (this.revokedKeyIds.has(envelope.keyId)) {
      return false;
    }
    const pubKey = this.publicKeys.get(envelope.keyId);
    if (!pubKey) return false;
    return crypto.verify(
      'SHA256',
      canonicalPayloadBytes(payload),
      pubKey,
      Buffer.from(envelope.signature, 'hex'),
    );
  }
}

export function createLocalEcdsaSigner(privateKeys: Record<string, string>): KmsSignerDelegate {
  return {
    async signDigest(keyId: string, data: Buffer): Promise<Buffer> {
      const priv = privateKeys[keyId];
      if (!priv) throw new Error(`Missing private key for ${keyId}`);
      return crypto.sign('SHA256', data, priv);
    },
  };
}

/**
 * HashiCorp Vault Transit KMS signer delegate (017):
 * Signs attestation bytes remotely via `/v1/transit/sign/<keyId>/sha2-256` without ever
 * exposing private key material to control-plane memory or task sandboxes.
 */
export function createVaultTransitSigner(options: {
  vaultAddr: string;
  vaultToken: string;
  mountPath?: string;
  fetchImpl?: typeof fetch;
}): KmsSignerDelegate {
  const base = options.vaultAddr.replace(/\/+$/, '');
  const mount = (options.mountPath ?? 'transit').replace(/^\/+|\/+$/g, '');
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    async signDigest(keyId: string, data: Buffer): Promise<Buffer> {
      const res = await fetchImpl(`${base}/v1/${mount}/sign/${encodeURIComponent(keyId)}/sha2-256`, {
        method: 'POST',
        headers: {
          'x-vault-token': options.vaultToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          input: data.toString('base64'),
          marshaling_algorithm: 'asn1',
        }),
      });
      if (!res.ok) {
        throw new Error(`Vault Transit sign failed (${res.status}) for key "${keyId}"`);
      }
      const json = (await res.json()) as { data?: { signature?: string } };
      const rawSig = json.data?.signature;
      if (!rawSig || !rawSig.includes(':')) {
        throw new Error(`Vault Transit returned invalid signature envelope for "${keyId}"`);
      }
      const b64 = rawSig.split(':').pop()!;
      return Buffer.from(b64, 'base64');
    },
  };
}
