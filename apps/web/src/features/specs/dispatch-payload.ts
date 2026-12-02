interface BatchDispatchPayloadInput {
  projectId: string;
  specIds: string[];
  templateSlug: string;
  backendOverride: string;
  modelOverride: string;
  reviewerModelOverride: string;
}

interface BatchDispatchPayload {
  projectId: string;
  specIds: string[];
  templateSlug: string;
  backendOverride?: string;
  modelOverride?: string;
  reviewerModel?: string;
}

function normalizeOverride(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function supportsReviewerModelOverride(templateSlug: string): boolean {
  return templateSlug === 'cross-model-hardening';
}

export function buildBatchDispatchPayload(input: BatchDispatchPayloadInput): BatchDispatchPayload {
  const backendOverride = normalizeOverride(input.backendOverride);
  const modelOverride = normalizeOverride(input.modelOverride);
  const reviewerModel = supportsReviewerModelOverride(input.templateSlug)
    ? normalizeOverride(input.reviewerModelOverride)
    : undefined;

  return {
    projectId: input.projectId,
    specIds: input.specIds,
    templateSlug: input.templateSlug,
    ...(backendOverride ? { backendOverride } : {}),
    ...(modelOverride ? { modelOverride } : {}),
    ...(reviewerModel ? { reviewerModel } : {}),
  };
}
