export interface BatchDispatchPayloadInput {
  projectId: string;
  specIds: string[];
  templateSlug: string;
  backendOverride: string;
  modelOverride: string;
  reviewerModelOverride: string;
  gatewayRoute?: string;
  wireApi?: string;
  reviewerGatewayRoute?: string;
}

export interface BatchDispatchPayload {
  projectId: string;
  specIds: string[];
  templateSlug: string;
  backendOverride?: string;
  modelOverride?: string;
  reviewerModel?: string;
  gatewayRoute?: string;
  wireApi?: string;
  reviewerGatewayRoute?: string;
}

function normalizeOverride(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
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
  const gatewayRoute = normalizeOverride(input.gatewayRoute);
  const wireApi = normalizeOverride(input.wireApi);
  const reviewerGatewayRoute = normalizeOverride(input.reviewerGatewayRoute);

  return {
    projectId: input.projectId,
    specIds: input.specIds,
    templateSlug: input.templateSlug,
    ...(backendOverride ? { backendOverride } : {}),
    ...(modelOverride ? { modelOverride } : {}),
    ...(reviewerModel ? { reviewerModel } : {}),
    ...(gatewayRoute ? { gatewayRoute } : {}),
    ...(wireApi ? { wireApi } : {}),
    ...(reviewerGatewayRoute ? { reviewerGatewayRoute } : {}),
  };
}
