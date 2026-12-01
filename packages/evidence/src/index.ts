import crypto from 'node:crypto';
import type {
  AttestationPayload,
  Attestor,
  SignatureEnvelope,
} from '@aidevos-open/contracts';

export function computeCanonicalDiffSha(binaryDiff: Buffer | string): string {
  const buf = typeof binaryDiff === 'string' ? Buffer.from(binaryDiff, 'utf8') : binaryDiff;
  return crypto.createHash('sha256').update('aidevos-open:diff:v1\n').update(buf).digest('hex');
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

export class HmacKeyringAttestor implements Attestor {
  private readonly activeKeyId: string;
  private readonly keyring: Map<string, Buffer>;

  constructor(activeKeyId: string, keys: Record<string, string>) {
    if (!keys[activeKeyId]) {
      throw new Error(`Active attestation keyId "${activeKeyId}" missing from keyring`);
    }
    this.activeKeyId = activeKeyId;
    this.keyring = new Map(
      Object.entries(keys).map(([id, secret]) => [id, Buffer.from(secret, 'utf8')]),
    );
  }

  async sign(payload: AttestationPayload): Promise<SignatureEnvelope> {
    const key = this.keyring.get(this.activeKeyId)!;
    const message = `${payload.headSha}:${payload.diffSha}:${stableStringify(payload)}`;
    const signature = crypto.createHmac('sha256', key).update(message).digest('hex');
    return {
      version: 1,
      alg: 'HMAC-SHA256',
      keyId: this.activeKeyId,
      signature,
    };
  }

  async verify(payload: AttestationPayload, envelope: SignatureEnvelope): Promise<boolean> {
    if (envelope.version !== 1 || envelope.alg !== 'HMAC-SHA256') {
      return false;
    }
    const key = this.keyring.get(envelope.keyId);
    if (!key) {
      return false;
    }
    const message = `${payload.headSha}:${payload.diffSha}:${stableStringify(payload)}`;
    const expected = crypto.createHmac('sha256', key).update(message).digest();
    const provided = Buffer.from(envelope.signature, 'hex');
    if (expected.length !== provided.length) {
      return false;
    }
    return crypto.timingSafeEqual(expected, provided);
  }
}

export interface ReleaseEligibilityInput {
  attestation: AttestationPayload;
  envelope: SignatureEnvelope;
  expectedGeneration: number;
  expectedHeadSha: string;
  expectedDiffSha: string;
  requiredGateNodeKeys: readonly string[];
  requireHumanApproval: boolean;
  attestor: Attestor;
}

export async function verifyReleaseEligibility(
  input: ReleaseEligibilityInput,
): Promise<{ eligible: true } | { eligible: false; reason: string }> {
  const { attestation, envelope } = input;

  if (attestation.generation !== input.expectedGeneration) {
    return { eligible: false, reason: 'generation_mismatch' };
  }
  if (attestation.headSha !== input.expectedHeadSha) {
    return { eligible: false, reason: 'head_sha_mismatch' };
  }
  if (attestation.diffSha !== input.expectedDiffSha) {
    return { eligible: false, reason: 'diff_sha_mismatch' };
  }

  const gateMap = new Map(attestation.gateReports.map((g) => [g.nodeKey, g]));
  for (const requiredKey of input.requiredGateNodeKeys) {
    const report = gateMap.get(requiredKey);
    if (!report) {
      return { eligible: false, reason: `missing_gate_report:${requiredKey}` };
    }
    if (report.exitCode !== 0) {
      return { eligible: false, reason: `gate_failed:${requiredKey}` };
    }
  }

  if (input.requireHumanApproval && attestation.approvalEvidenceIds.length === 0) {
    return { eligible: false, reason: 'missing_human_approval' };
  }

  const validSig = await input.attestor.verify(attestation, envelope);
  if (!validSig) {
    return { eligible: false, reason: 'invalid_attestation_signature' };
  }

  return { eligible: true };
}

export * from './git-diff.js';
export * from './kms-attestor.js';
export * from './object-store.js';


