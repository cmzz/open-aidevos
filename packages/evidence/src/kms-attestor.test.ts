import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { computeCanonicalDiffSha, verifyReleaseEligibility } from './index.js';
import { createLocalEcdsaSigner, EcdsaKmsAttestor } from './kms-attestor.js';

describe('009 EcdsaKmsAttestor rotation & revocation', () => {
  it('signs/verifies ECDSA-P256-SHA256 across key rotation and rejects revoked keys fail-closed', async () => {
    const kp1 = crypto.generateKeyPairSync('ec', {
      namedCurve: 'P-256',
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const kp2 = crypto.generateKeyPairSync('ec', {
      namedCurve: 'P-256',
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const payload = {
      orgId: 'org-1',
      projectId: 'proj-1',
      runId: 'run-kms-1',
      generation: 1,
      specDigest: '1'.repeat(64),
      templateDigest: '2'.repeat(64),
      policyDigest: '3'.repeat(64),
      baseSha: 'a'.repeat(40),
      headSha: 'b'.repeat(40),
      diffSha: computeCanonicalDiffSha('diff --git a/x.ts b/x.ts\n+export const y = 1;\n'),
      candidateBundleDigest: '4'.repeat(64),
      toolchainDigest: '5'.repeat(64),
      gateReports: [{ nodeKey: 'verify', exitCode: 0, reportDigest: '6'.repeat(64) }],
      approvalEvidenceIds: ['app-1'],
    };

    const attestorV1 = new EcdsaKmsAttestor({
      activeKeyId: 'kms-key-1',
      publicKeys: { 'kms-key-1': kp1.publicKey },
      signer: createLocalEcdsaSigner({ 'kms-key-1': kp1.privateKey }),
    });
    const env = await attestorV1.sign(payload);
    expect(env.alg).toBe('ECDSA-P256-SHA256');

    const attestorV2 = new EcdsaKmsAttestor({
      activeKeyId: 'kms-key-2',
      publicKeys: { 'kms-key-1': kp1.publicKey, 'kms-key-2': kp2.publicKey },
      signer: createLocalEcdsaSigner({ 'kms-key-2': kp2.privateKey }),
    });

    expect(
      await verifyReleaseEligibility({
        attestation: payload,
        envelope: env,
        expectedGeneration: 1,
        expectedHeadSha: payload.headSha,
        expectedDiffSha: payload.diffSha,
        requiredGateNodeKeys: ['verify'],
        requireHumanApproval: true,
        attestor: attestorV2,
      }),
    ).toEqual({ eligible: true });

    // Revoke kms-key-1 -> old envelope immediately rejected fail-closed
    attestorV2.revokeKey('kms-key-1');
    expect(
      await verifyReleaseEligibility({
        attestation: payload,
        envelope: env,
        expectedGeneration: 1,
        expectedHeadSha: payload.headSha,
        expectedDiffSha: payload.diffSha,
        requiredGateNodeKeys: ['verify'],
        requireHumanApproval: true,
        attestor: attestorV2,
      }),
    ).toEqual({ eligible: false, reason: 'invalid_attestation_signature' });
  });
});
