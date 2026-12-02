export interface LandingProofCapabilities {
  supportsProtectedLandingProof?: boolean;
}

export interface LandingProofFile {
  path: string;
  sha256: string;
}

export interface VerifySpecLandingProofInput {
  capabilities: LandingProofCapabilities;
  targetRef: string;
  defaultBranch: string;
  reservedChangeKey: string;
  landingFiles: readonly LandingProofFile[];
  attestedFiles: readonly LandingProofFile[];
  landingBundleSha: string;
  attestedBundleSha: string;
}

export type LandingProofViolationCode =
  | 'protected_landing_proof_unsupported'
  | 'target_ref_mismatch'
  | 'invalid_reserved_change_key'
  | 'invalid_file_path'
  | 'duplicate_file_path'
  | 'invalid_file_hash'
  | 'unexpected_landing_file'
  | 'missing_landing_file'
  | 'file_hash_mismatch'
  | 'invalid_landing_bundle_sha'
  | 'invalid_attested_bundle_sha'
  | 'bundle_sha_mismatch';

export interface LandingProofViolation {
  code: LandingProofViolationCode;
  message: string;
  path?: string;
  expected?: string;
  actual?: string;
}

export type LandingProofReason = 'verified' | LandingProofViolationCode;

export interface SpecLandingProofResult {
  verified: boolean;
  reason: LandingProofReason;
  violations: LandingProofViolation[];
}

const SHA_256_PATTERN = /^[0-9a-f]{64}$/;
const RESERVED_CHANGE_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function addViolation(
  violations: LandingProofViolation[],
  code: LandingProofViolationCode,
  message: string,
  details: Pick<LandingProofViolation, 'path' | 'expected' | 'actual'> = {},
): void {
  violations.push({ code, message, ...details });
}

function isValidLandingPath(path: string, allowedPrefix: string): boolean {
  if (
    path.includes('\0') ||
    path.includes('\\') ||
    path.startsWith('/') ||
    !path.startsWith(allowedPrefix)
  ) {
    return false;
  }

  const relativePath = path.slice(allowedPrefix.length);
  if (relativePath.length === 0) {
    return false;
  }
  return relativePath
    .split('/')
    .every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

function indexFiles(
  files: readonly LandingProofFile[],
  collectionName: 'landing' | 'attested',
  allowedPrefix: string,
  violations: LandingProofViolation[],
): Map<string, LandingProofFile> {
  const indexed = new Map<string, LandingProofFile>();
  for (const file of files) {
    if (!isValidLandingPath(file.path, allowedPrefix)) {
      addViolation(
        violations,
        'invalid_file_path',
        `The ${collectionName} file path must be a safe file under ${allowedPrefix}.`,
        { path: file.path },
      );
    }
    if (!SHA_256_PATTERN.test(file.sha256)) {
      addViolation(
        violations,
        'invalid_file_hash',
        `The ${collectionName} file hash must be a lowercase SHA-256 digest.`,
        { path: file.path },
      );
    }
    if (indexed.has(file.path)) {
      addViolation(
        violations,
        'duplicate_file_path',
        `The ${collectionName} file path must be unique.`,
        { path: file.path },
      );
      continue;
    }
    indexed.set(file.path, file);
  }
  return indexed;
}

function verifyBundleSha(
  value: string,
  code: 'invalid_landing_bundle_sha' | 'invalid_attested_bundle_sha',
  violations: LandingProofViolation[],
): boolean {
  if (SHA_256_PATTERN.test(value)) {
    return true;
  }
  addViolation(
    violations,
    code,
    'The bundle SHA must be a lowercase SHA-256 digest.',
    { actual: value },
  );
  return false;
}

export function verifySpecLandingProof(
  input: VerifySpecLandingProofInput,
): SpecLandingProofResult {
  const violations: LandingProofViolation[] = [];
  if (input.capabilities.supportsProtectedLandingProof !== true) {
    addViolation(
      violations,
      'protected_landing_proof_unsupported',
      'The Forge must explicitly support protected landing proofs.',
    );
  }

  const expectedTargetRef = `refs/heads/${input.defaultBranch}`;
  if (input.targetRef !== expectedTargetRef) {
    addViolation(
      violations,
      'target_ref_mismatch',
      'The landing target must be the default branch ref.',
      { expected: expectedTargetRef, actual: input.targetRef },
    );
  }

  const reservedChangeKeyIsValid = RESERVED_CHANGE_KEY_PATTERN.test(
    input.reservedChangeKey,
  );
  if (!reservedChangeKeyIsValid) {
    addViolation(
      violations,
      'invalid_reserved_change_key',
      'The reserved change key must be a single safe path segment.',
      { actual: input.reservedChangeKey },
    );
  }

  const allowedPrefix = `openspec/changes/${input.reservedChangeKey}/`;
  const landingFiles = indexFiles(
    input.landingFiles,
    'landing',
    allowedPrefix,
    violations,
  );
  const attestedFiles = indexFiles(
    input.attestedFiles,
    'attested',
    allowedPrefix,
    violations,
  );

  for (const [path, attestedFile] of attestedFiles) {
    const landingFile = landingFiles.get(path);
    if (landingFile === undefined) {
      addViolation(
        violations,
        'missing_landing_file',
        'The landing tree is missing an attested file.',
        { path, expected: attestedFile.sha256 },
      );
      continue;
    }
    if (landingFile.sha256 !== attestedFile.sha256) {
      addViolation(
        violations,
        'file_hash_mismatch',
        'The landing file hash does not match the attested file hash.',
        { path, expected: attestedFile.sha256, actual: landingFile.sha256 },
      );
    }
  }

  for (const path of landingFiles.keys()) {
    if (!attestedFiles.has(path)) {
      addViolation(
        violations,
        'unexpected_landing_file',
        'The landing tree contains a file outside the exact attested path set.',
        { path },
      );
    }
  }

  const landingBundleShaIsValid = verifyBundleSha(
    input.landingBundleSha,
    'invalid_landing_bundle_sha',
    violations,
  );
  const attestedBundleShaIsValid = verifyBundleSha(
    input.attestedBundleSha,
    'invalid_attested_bundle_sha',
    violations,
  );
  if (
    landingBundleShaIsValid &&
    attestedBundleShaIsValid &&
    input.landingBundleSha !== input.attestedBundleSha
  ) {
    addViolation(
      violations,
      'bundle_sha_mismatch',
      'The landing bundle SHA does not match the attested bundle SHA.',
      { expected: input.attestedBundleSha, actual: input.landingBundleSha },
    );
  }

  if (violations.length === 0) {
    return {
      verified: true,
      reason: 'verified',
      violations: [],
    };
  }

  return {
    verified: false,
    reason: violations[0]!.code,
    violations,
  };
}
