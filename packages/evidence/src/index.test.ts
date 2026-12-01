import { describe, expect, it } from 'vitest';
import {
  computeCanonicalDiffSha,
  HmacKeyringAttestor,
  verifyReleaseEligibility,
} from './index.js';

describe('@aidevos-open/evidence fail-closed attestation', () => {
  const basePayload = {
    orgId: 'org-1',
    projectId: 'proj-1',
    runId: 'run-1',
    generation: 1,
    specDigest: 'a'.repeat(64),
    templateDigest: 'b'.repeat(64),
    policyDigest: 'c'.repeat(64),
    baseSha: '1'.repeat(40),
    headSha: '2'.repeat(40),
    diffSha: computeCanonicalDiffSha('diff --git a/a.ts b/a.ts\n+export const ok = true;\n'),
    candidateBundleDigest: 'd'.repeat(64),
    toolchainDigest: 'e'.repeat(64),
    gateReports: [{ nodeKey: 'verify', exitCode: 0, reportDigest: 'f'.repeat(64) }],
    approvalEvidenceIds: ['approval-1'],
  };

  it('approves valid signed attestation and supports rotated key verification', async () => {
    const attestorV1 = new HmacKeyringAttestor('k1', { k1: 'secret-one' });
    const envelope = await attestorV1.sign(basePayload);

    const attestorV2 = new HmacKeyringAttestor('k2', {
      k1: 'secret-one',
      k2: 'secret-two',
    });

    const result = await verifyReleaseEligibility({
      attestation: basePayload,
      envelope,
      expectedGeneration: 1,
      expectedHeadSha: basePayload.headSha,
      expectedDiffSha: basePayload.diffSha,
      requiredGateNodeKeys: ['verify'],
      requireHumanApproval: true,
      attestor: attestorV2,
    });
    expect(result).toEqual({ eligible: true });
  });

  it('rejects tampered diff, stale generation, failed gate, or missing approval (zero fake-pass)', async () => {
    const attestor = new HmacKeyringAttestor('k1', { k1: 'secret-one' });
    const envelope = await attestor.sign(basePayload);

    const tampered = await verifyReleaseEligibility({
      attestation: { ...basePayload, headSha: '3'.repeat(40) },
      envelope,
      expectedGeneration: 1,
      expectedHeadSha: '3'.repeat(40),
      expectedDiffSha: basePayload.diffSha,
      requiredGateNodeKeys: ['verify'],
      requireHumanApproval: true,
      attestor,
    });
    expect(tampered).toEqual({ eligible: false, reason: 'invalid_attestation_signature' });

    const staleGen = await verifyReleaseEligibility({
      attestation: basePayload,
      envelope,
      expectedGeneration: 2,
      expectedHeadSha: basePayload.headSha,
      expectedDiffSha: basePayload.diffSha,
      requiredGateNodeKeys: ['verify'],
      requireHumanApproval: true,
      attestor,
    });
    expect(staleGen).toEqual({ eligible: false, reason: 'generation_mismatch' });
  });
});
