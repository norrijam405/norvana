export type OpportunityEvidence = {
  value: number;
  evidenceRef: string;
  observedAt: string;
};

export type OpportunityInput = {
  canonicalProductKey: string;
  demandScore: OpportunityEvidence | null;
  sampledVideos: OpportunityEvidence | null;
  usefulDemonstrations: OpportunityEvidence | null;
  originalFootageAvailable: boolean;
  exactProductMatch: boolean;
  additionalCostCents: number | null;
};

export function assessContentOpportunity(
  input: OpportunityInput,
  now: Date = new Date()
) {
  if (!input.canonicalProductKey?.trim()) {
    throw new Error("PRODUCT_IDENTITY_REQUIRED");
  }

  if (!Number.isFinite(now.getTime())) {
    throw new Error("INVALID_ASSESSMENT_TIME");
  }

  const missing: string[] = [];
  const evidenceRefs = new Set<string>();

  function read(
    metric: OpportunityEvidence | null,
    name: string,
    max: number
  ): number | null {
    if (metric == null) {
      missing.push(name);
      return null;
    }

    if (
      !Number.isFinite(metric.value) ||
      metric.value < 0 ||
      metric.value > max ||
      !metric.evidenceRef?.trim()
    ) {
      throw new Error(`INVALID_EVIDENCE:${name}`);
    }

    const observed = Date.parse(metric.observedAt);

    if (!Number.isFinite(observed) || observed > now.getTime()) {
      throw new Error(`INVALID_OBSERVATION_TIME:${name}`);
    }

    if (now.getTime() - observed > 72 * 3600000) {
      missing.push(`${name}:STALE`);
      return null;
    }

    evidenceRefs.add(metric.evidenceRef.trim());
    return metric.value;
  }

  const demand = read(input.demandScore, "demandScore", 100);
  const sampled = read(input.sampledVideos, "sampledVideos", 100000);
  const useful = read(
    input.usefulDemonstrations,
    "usefulDemonstrations",
    100000
  );

  if (
    (sampled !== null && !Number.isInteger(sampled)) ||
    (useful !== null && !Number.isInteger(useful)) ||
    (sampled !== null && useful !== null && useful > sampled)
  ) {
    throw new Error("INVALID_COMPETITION_SAMPLE");
  }

  if (
    input.additionalCostCents !== null &&
    (!Number.isSafeInteger(input.additionalCostCents) ||
      input.additionalCostCents < 0)
  ) {
    throw new Error("INVALID_CONTENT_COST");
  }

  if (
    typeof input.originalFootageAvailable !== "boolean" ||
    typeof input.exactProductMatch !== "boolean"
  ) {
    throw new Error("INVALID_FOOTAGE_READINESS");
  }

  // A small sample cannot establish a market-wide content gap.
  const minimumSample = 10;

  const gapScore =
    sampled !== null &&
    useful !== null &&
    sampled >= minimumSample
      ? Math.round((1 - useful / sampled) * 100)
      : null;

  if (gapScore === null) {
    missing.push("adequateCompetitionSample");
  }

  if (input.additionalCostCents === null) {
    missing.push("additionalCostCents");
  }

  const opportunityScore =
    demand !== null && gapScore !== null
      ? Math.round(demand * 0.6 + gapScore * 0.4)
      : null;

  const blockers: string[] = [];

  if (!input.originalFootageAvailable) {
    blockers.push("ORIGINAL_FOOTAGE_REQUIRED");
  }

  if (!input.exactProductMatch) {
    blockers.push("EXACT_PRODUCT_MATCH_REQUIRED");
  }

  if (input.additionalCostCents !== 0) {
    blockers.push("ZERO_COST_NOT_ESTABLISHED");
  }

  const recommendation =
    blockers.length > 0
      ? "HOLD"
      : opportunityScore === null
        ? "RESEARCH_MORE"
        : opportunityScore >= 65
          ? "DRAFT_CONTENT"
          : "LOW_PRIORITY";

  return {
    schemaVersion: "ACRE_ERA_CONTENT_OPPORTUNITY_R1",
    canonicalProductKey: input.canonicalProductKey,
    assessedAt: now.toISOString(),
    demandScore: demand,
    sampledVideos: sampled,
    usefulDemonstrations: useful,
    sampledContentGapScore: gapScore,
    opportunityScore,
    recommendation,
    missingInformation: missing,
    blockers,
    evidenceRefs: [...evidenceRefs],
    evidenceState: "OPERATOR_REPORTED_NOT_INDEPENDENTLY_VERIFIED",
    approvalState: "DRAFT_ONLY",
    commercialAuthorization: false,
    publishingAuthorized: false,
    spendingAuthorized: false,
    additionalCostCents: input.additionalCostCents
  } as const;
}
