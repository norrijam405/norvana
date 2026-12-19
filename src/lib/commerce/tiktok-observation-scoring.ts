/**
 * Deterministic, explainable scoring and economics evaluation for TikTok
 * product demand observations.
 *
 * Non-negotiable rules:
 * - Missing commission is NOT zero commission.
 * - Missing costs are NOT zero costs.
 * - Unknown costs or commissions never produce a guaranteed profit or fabricated margin.
 * - Demand scores never override authorization, provenance, rights, or economics gates.
 */

export type TikTokConnectionState =
  | "LIVE_AUTHORIZED_SOURCE"
  | "MANUAL_EVIDENCE"
  | "UNAVAILABLE"
  | "NOT_CONNECTED"
  | "NOT_VERIFIED";

export type TikTokMetricState =
  | "REPORTED_ZERO"
  | "REPORTED_POSITIVE"
  | "MISSING"
  | "UNAVAILABLE"
  | "UNVERIFIED";

export type NormalizedTikTokMetric = {
  state: TikTokMetricState;
  value: number | null;
  verified: boolean;
  verificationState: "VERIFIED" | "NOT_INDEPENDENTLY_VERIFIED" | "NOT_APPLICABLE";
};

export type TikTokFreshnessState = "FRESH" | "AGING" | "NEAR_EXPIRY" | "STALE";

export type TikTokEvidenceQuality =
  | "STRONG_INDEPENDENT_VERIFICATION"
  | "AUTHORIZED_SINGLE_SOURCE"
  | "OPERATOR_MANUAL_CAPTURE"
  | "WEAK_MANUAL_EVIDENCE";

export type TikTokEconomicsState =
  | "KNOWN_POSITIVE_CONTRIBUTION"
  | "KNOWN_NEGATIVE_CONTRIBUTION"
  | "INCOMPLETE_ECONOMICS"
  | "UNVERIFIED_ASSUMPTIONS";

export type TikTokCommerceCandidateLane =
  | "AFFILIATE_CANDIDATE"
  | "SUPPLIER_CANDIDATE"
  | "UNSPECIFIED";

export type TikTokEconomicsInput = {
  commerceLane?: unknown;
  verifiedAffiliateCommissionCents?: unknown;
  commissionVerified?: unknown;
  commissionEvidenceRef?: unknown;
  estimatedProductCostCents?: unknown;
  productCostVerified?: unknown;
  estimatedFulfillmentCostCents?: unknown;
  fulfillmentCostVerified?: unknown;
  estimatedFeeReserveCents?: unknown;
  feeReserveVerified?: unknown;
};

export type NormalizedTikTokEconomics = {
  commerceLane: TikTokCommerceCandidateLane;
  economicsState: TikTokEconomicsState;
  salePriceCents: number;
  currency: string;
  verifiedAffiliateCommissionCents: number | null;
  commissionVerified: boolean;
  commissionEvidenceRef: string | null;
  estimatedProductCostCents: number | null;
  productCostVerified: boolean;
  estimatedFulfillmentCostCents: number | null;
  fulfillmentCostVerified: boolean;
  estimatedFeeReserveCents: number | null;
  feeReserveVerified: boolean;
  revenueBasis: "AFFILIATE_COMMISSION" | "RETAIL_SALE" | "UNKNOWN";
  grossContributionCents: number | null;
  grossMarginBps: number | null;
  assumptionsVerified: boolean;
  missingInputs: string[];
  notes: string[];
};

export type ScorableTikTokObservation = {
  canonicalProductKey: string;
  externalProductId: string;
  productName: string;
  productCategory: string | null;
  priceCents: number;
  currency: string;
  sourceAuthorizationState: TikTokConnectionState;
  evidenceQuality: TikTokEvidenceQuality;
  truthState: "OBSERVED" | "VERIFIED" | "CONFLICT";
  observedAt: string;
  maxObservationAgeMs: number;
  demandMetrics: {
    unitsSold: NormalizedTikTokMetric;
    orderVelocityPerDay: NormalizedTikTokMetric;
    gmvCents: NormalizedTikTokMetric;
    activeCreatorCount: NormalizedTikTokMetric;
    trendIndex: NormalizedTikTokMetric;
  };
  engagementMetrics: {
    viewCount: NormalizedTikTokMetric;
    likeCount: NormalizedTikTokMetric;
    commentCount: NormalizedTikTokMetric;
    shareCount: NormalizedTikTokMetric;
    saveCount: NormalizedTikTokMetric;
  };
  metricAvailability: {
    reportedPositiveKeys: string[];
    reportedZeroKeys: string[];
    missingKeys: string[];
    unavailableKeys: string[];
    unverifiedKeys: string[];
    reportedCount: number;
    totalCount: number;
    completenessPct: number;
  };
  economics: NormalizedTikTokEconomics;
  riskFlags: string[];
  conflictReasons: string[];
};

export type TikTokScoringDimension = {
  score: number;
  weightPct: number;
  detail: string;
};

export type TikTokObservationScore = {
  overallScore: number;
  confidenceScore: number;
  completenessPct: number;
  freshnessState: TikTokFreshnessState;
  ageHours: number;
  dimensions: {
    demandEvidence: TikTokScoringDimension;
    priceFit: TikTokScoringDimension;
    economicsReadiness: TikTokScoringDimension;
    evidenceQuality: TikTokScoringDimension;
    sourceAuthorization: TikTokScoringDimension;
    freshness: TikTokScoringDimension;
    metricCompleteness: TikTokScoringDimension;
    riskPenalty: { pointsDeducted: number; maxDeduction: number; detail: string };
  };
  positiveFactors: string[];
  negativeFactors: string[];
  missingInformation: string[];
  holdReasons: string[];
  riskFlags: string[];
  holdStatus: "HELD";
  observationEligibleForQualificationReview: boolean;
  commercialAuthorizationGate: "BLOCKED_OBSERVATION_DOES_NOT_GRANT_COMMERCIAL_AUTHORITY";
  explanation: string;
};

export class TikTokEconomicsValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "TikTokEconomicsValidationError";
    this.code = code;
  }
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

function parseOptionalNonNegativeCents(value: unknown, fieldLabel: string): number | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "boolean" || typeof value === "object") {
    throw new TikTokEconomicsValidationError(
      "TIKTOK_ECONOMICS_VALUE_INVALID",
      `${fieldLabel} must be a non-negative integer cent amount or omitted when unknown.`
    );
  }
  const numeric = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(numeric) || numeric < 0 || !Number.isInteger(numeric) || numeric > 100_000_000) {
    throw new TikTokEconomicsValidationError(
      "TIKTOK_ECONOMICS_VALUE_INVALID",
      `${fieldLabel} must be a non-negative integer cent amount.`
    );
  }
  return numeric;
}

function parseLane(value: unknown): TikTokCommerceCandidateLane {
  if (value === undefined || value === null || value === "") return "UNSPECIFIED";
  const normalized = String(value).trim().toUpperCase();
  if (
    normalized === "AFFILIATE_CANDIDATE" ||
    normalized === "SUPPLIER_CANDIDATE" ||
    normalized === "UNSPECIFIED"
  ) {
    return normalized;
  }
  throw new TikTokEconomicsValidationError(
    "TIKTOK_ECONOMICS_LANE_INVALID",
    "Commerce candidate lane must be AFFILIATE_CANDIDATE, SUPPLIER_CANDIDATE, or UNSPECIFIED."
  );
}

export function evaluateTikTokObservationEconomics(input: {
  salePriceCents: number;
  currency: string;
  raw?: TikTokEconomicsInput | null;
}): NormalizedTikTokEconomics {
  const raw = input.raw ?? {};
  const commerceLane = parseLane(raw.commerceLane);
  const verifiedAffiliateCommissionCents = parseOptionalNonNegativeCents(
    raw.verifiedAffiliateCommissionCents,
    "verifiedAffiliateCommissionCents"
  );
  const estimatedProductCostCents = parseOptionalNonNegativeCents(
    raw.estimatedProductCostCents,
    "estimatedProductCostCents"
  );
  const estimatedFulfillmentCostCents = parseOptionalNonNegativeCents(
    raw.estimatedFulfillmentCostCents,
    "estimatedFulfillmentCostCents"
  );
  const estimatedFeeReserveCents = parseOptionalNonNegativeCents(
    raw.estimatedFeeReserveCents,
    "estimatedFeeReserveCents"
  );

  const commissionEvidenceRef =
    typeof raw.commissionEvidenceRef === "string" && raw.commissionEvidenceRef.trim()
      ? raw.commissionEvidenceRef.trim().slice(0, 500)
      : null;

  const commissionVerified =
    raw.commissionVerified === true &&
    verifiedAffiliateCommissionCents !== null &&
    Boolean(commissionEvidenceRef);
  const productCostVerified =
    raw.productCostVerified === true && estimatedProductCostCents !== null;
  const fulfillmentCostVerified =
    raw.fulfillmentCostVerified === true && estimatedFulfillmentCostCents !== null;
  const feeReserveVerified =
    raw.feeReserveVerified === true && estimatedFeeReserveCents !== null;

  const missingInputs: string[] = [];
  const notes: string[] = [];

  const wantsAffiliate =
    commerceLane === "AFFILIATE_CANDIDATE" ||
    (commerceLane === "UNSPECIFIED" &&
      verifiedAffiliateCommissionCents !== null &&
      estimatedProductCostCents === null);

  const wantsSupplier =
    commerceLane === "SUPPLIER_CANDIDATE" ||
    (commerceLane === "UNSPECIFIED" &&
      !wantsAffiliate &&
      (estimatedProductCostCents !== null || estimatedFulfillmentCostCents !== null));

  if (!wantsAffiliate && !wantsSupplier) {
    missingInputs.push("Verified affiliate commission is unknown (not zero).");
    missingInputs.push("Estimated product cost is unknown (not zero).");
    missingInputs.push("Estimated fulfillment cost is unknown (not zero).");
    missingInputs.push("Fee and return reserve is unknown (not zero).");
    notes.push("Observation records demand evidence only; unit economics have not been supplied.");

    return {
      commerceLane,
      economicsState: "INCOMPLETE_ECONOMICS",
      salePriceCents: input.salePriceCents,
      currency: input.currency,
      verifiedAffiliateCommissionCents,
      commissionVerified,
      commissionEvidenceRef,
      estimatedProductCostCents,
      productCostVerified,
      estimatedFulfillmentCostCents,
      fulfillmentCostVerified,
      estimatedFeeReserveCents,
      feeReserveVerified,
      revenueBasis: "UNKNOWN",
      grossContributionCents: null,
      grossMarginBps: null,
      assumptionsVerified: false,
      missingInputs,
      notes,
    };
  }

  if (wantsAffiliate) {
    if (verifiedAffiliateCommissionCents === null) {
      missingInputs.push("Verified affiliate commission is unknown (not zero).");
    }
    if (estimatedFeeReserveCents === null) {
      missingInputs.push("Affiliate fee/acquisition reserve is unknown (not zero).");
    }

    if (missingInputs.length > 0) {
      notes.push("Affiliate contribution cannot be calculated while commission or reserve inputs are missing.");
      return {
        commerceLane: "AFFILIATE_CANDIDATE",
        economicsState: "INCOMPLETE_ECONOMICS",
        salePriceCents: input.salePriceCents,
        currency: input.currency,
        verifiedAffiliateCommissionCents,
        commissionVerified,
        commissionEvidenceRef,
        estimatedProductCostCents,
        productCostVerified,
        estimatedFulfillmentCostCents,
        fulfillmentCostVerified,
        estimatedFeeReserveCents,
        feeReserveVerified,
        revenueBasis: "AFFILIATE_COMMISSION",
        grossContributionCents: null,
        grossMarginBps: null,
        assumptionsVerified: false,
        missingInputs,
        notes,
      };
    }

    const commission = verifiedAffiliateCommissionCents as number;
    const reserve = estimatedFeeReserveCents as number;
    const contribution = commission - reserve;
    const marginBps =
      commission > 0
        ? Math.round((contribution / commission) * 10_000)
        : contribution < 0
          ? -10_000
          : 0;
    const assumptionsVerified = commissionVerified && feeReserveVerified;

    const economicsState: TikTokEconomicsState =
      contribution <= 0
        ? "KNOWN_NEGATIVE_CONTRIBUTION"
        : assumptionsVerified
          ? "KNOWN_POSITIVE_CONTRIBUTION"
          : "UNVERIFIED_ASSUMPTIONS";

    if (!commissionVerified) {
      notes.push("Affiliate commission amount is unverified or lacks programme evidence.");
    }
    if (!feeReserveVerified) {
      notes.push("Affiliate reserve/cost assumption is not independently verified.");
    }

    return {
      commerceLane: "AFFILIATE_CANDIDATE",
      economicsState,
      salePriceCents: input.salePriceCents,
      currency: input.currency,
      verifiedAffiliateCommissionCents,
      commissionVerified,
      commissionEvidenceRef,
      estimatedProductCostCents,
      productCostVerified,
      estimatedFulfillmentCostCents,
      fulfillmentCostVerified,
      estimatedFeeReserveCents,
      feeReserveVerified,
      revenueBasis: "AFFILIATE_COMMISSION",
      grossContributionCents: contribution,
      grossMarginBps: marginBps,
      assumptionsVerified,
      missingInputs,
      notes,
    };
  }

  // Supplier / resale candidate economics
  if (estimatedProductCostCents === null) {
    missingInputs.push("Estimated product cost is unknown (not zero).");
  }
  if (estimatedFulfillmentCostCents === null) {
    missingInputs.push("Estimated fulfillment cost is unknown (not zero).");
  }
  if (estimatedFeeReserveCents === null) {
    missingInputs.push("Fee and return reserve is unknown (not zero).");
  }

  if (missingInputs.length > 0) {
    notes.push("Supplier contribution cannot be calculated while landed cost or reserve inputs are missing.");
    return {
      commerceLane: "SUPPLIER_CANDIDATE",
      economicsState: "INCOMPLETE_ECONOMICS",
      salePriceCents: input.salePriceCents,
      currency: input.currency,
      verifiedAffiliateCommissionCents,
      commissionVerified,
      commissionEvidenceRef,
      estimatedProductCostCents,
      productCostVerified,
      estimatedFulfillmentCostCents,
      fulfillmentCostVerified,
      estimatedFeeReserveCents,
      feeReserveVerified,
      revenueBasis: "RETAIL_SALE",
      grossContributionCents: null,
      grossMarginBps: null,
      assumptionsVerified: false,
      missingInputs,
      notes,
    };
  }

  const totalCosts =
    (estimatedProductCostCents as number) +
    (estimatedFulfillmentCostCents as number) +
    (estimatedFeeReserveCents as number);
  const contribution = input.salePriceCents - totalCosts;
  const marginBps =
    input.salePriceCents > 0
      ? Math.round((contribution / input.salePriceCents) * 10_000)
      : null;
  const assumptionsVerified =
    productCostVerified && fulfillmentCostVerified && feeReserveVerified;

  const economicsState: TikTokEconomicsState =
    contribution <= 0
      ? "KNOWN_NEGATIVE_CONTRIBUTION"
      : assumptionsVerified
        ? "KNOWN_POSITIVE_CONTRIBUTION"
        : "UNVERIFIED_ASSUMPTIONS";

  if (!assumptionsVerified) {
    notes.push("One or more supplier cost or reserve inputs remain unverified estimates.");
  }

  return {
    commerceLane: "SUPPLIER_CANDIDATE",
    economicsState,
    salePriceCents: input.salePriceCents,
    currency: input.currency,
    verifiedAffiliateCommissionCents,
    commissionVerified,
    commissionEvidenceRef,
    estimatedProductCostCents,
    productCostVerified,
    estimatedFulfillmentCostCents,
    fulfillmentCostVerified,
    estimatedFeeReserveCents,
    feeReserveVerified,
    revenueBasis: "RETAIL_SALE",
    grossContributionCents: contribution,
    grossMarginBps: marginBps,
    assumptionsVerified,
    missingInputs,
    notes,
  };
}

function logScale(value: number | null, saturation: number): number {
  if (value === null || !Number.isFinite(value) || value <= 0) return 0;
  return clamp(Math.log1p(value) / Math.log1p(saturation), 0, 1);
}

function usableMetricValue(metric: NormalizedTikTokMetric): number | null {
  if (metric.state === "REPORTED_POSITIVE" || metric.state === "REPORTED_ZERO") {
    return metric.value;
  }
  if (metric.state === "UNVERIFIED" && metric.value !== null) {
    // Unverified claims carry discounted analytical weight and lower confidence.
    return metric.value * 0.5;
  }
  return null;
}

export function classifyTikTokFreshness(
  observedAtIso: string,
  now: Date,
  maxObservationAgeMs: number
): { state: TikTokFreshnessState; ageMs: number; ageHours: number; score: number } {
  const observedMs = new Date(observedAtIso).getTime();
  const ageMs = Math.max(0, now.getTime() - observedMs);
  const ageHours = Math.round((ageMs / 3_600_000) * 10) / 10;

  if (ageMs > maxObservationAgeMs) {
    return { state: "STALE", ageMs, ageHours, score: 0 };
  }

  const ratio = maxObservationAgeMs > 0 ? ageMs / maxObservationAgeMs : 1;
  if (ratio <= 0.25) {
    return { state: "FRESH", ageMs, ageHours, score: 100 };
  }
  if (ratio <= 0.6) {
    return { state: "AGING", ageMs, ageHours, score: 74 };
  }
  return { state: "NEAR_EXPIRY", ageMs, ageHours, score: 42 };
}

export function scoreTikTokObservation(
  observation: ScorableTikTokObservation,
  options?: { now?: Date }
): TikTokObservationScore {
  const now = options?.now ?? new Date();
  const positiveFactors: string[] = [];
  const negativeFactors: string[] = [];
  const missingInformation: string[] = [];
  const holdReasons: string[] = [];
  const riskFlags = Array.from(new Set(observation.riskFlags));

  // 1. Demand & engagement evidence (25%)
  const unitsSold = usableMetricValue(observation.demandMetrics.unitsSold);
  const velocity = usableMetricValue(observation.demandMetrics.orderVelocityPerDay);
  const gmv = usableMetricValue(observation.demandMetrics.gmvCents);
  const creators = usableMetricValue(observation.demandMetrics.activeCreatorCount);
  const trend = usableMetricValue(observation.demandMetrics.trendIndex);
  const views = usableMetricValue(observation.engagementMetrics.viewCount);
  const likes = usableMetricValue(observation.engagementMetrics.likeCount);
  const shares = usableMetricValue(observation.engagementMetrics.shareCount);
  const saves = usableMetricValue(observation.engagementMetrics.saveCount);

  const demandScore = Math.round(
    (logScale(unitsSold, 5_000) * 0.28 +
      logScale(velocity, 250) * 0.18 +
      logScale(gmv, 10_000_000) * 0.14 +
      logScale(creators, 150) * 0.1 +
      (trend !== null ? clamp(trend / 100, 0, 1) : 0) * 0.1 +
      logScale(views, 1_000_000) * 0.08 +
      logScale(likes, 100_000) * 0.04 +
      logScale(shares, 25_000) * 0.04 +
      logScale(saves, 25_000) * 0.04) *
      100
  );

  if (demandScore >= 60) {
    positiveFactors.push(`Observed TikTok demand/engagement activity is strong (${demandScore}/100).`);
  } else if (demandScore >= 30) {
    positiveFactors.push(`Moderate TikTok demand/engagement activity recorded (${demandScore}/100).`);
  } else {
    negativeFactors.push(`Limited reported TikTok demand evidence (${demandScore}/100).`);
  }

  if (observation.demandMetrics.unitsSold.state === "REPORTED_ZERO") {
    negativeFactors.push("Units sold was explicitly reported as 0.");
    if (!riskFlags.includes("ZERO_UNITS_SOLD_REPORTED")) {
      riskFlags.push("ZERO_UNITS_SOLD_REPORTED");
    }
  }

  // 2. Product price fit (10%)
  const priceDollars = observation.priceCents / 100;
  let priceFitScore = 75;
  if (observation.priceCents < 800) {
    priceFitScore = 35;
    negativeFactors.push(`Low headline price ($${priceDollars.toFixed(2)}) leaves thin room for parcel shipping or referral payout.`);
    if (!riskFlags.includes("LOW_HEADLINE_PRICE_SHIPPING_RISK")) {
      riskFlags.push("LOW_HEADLINE_PRICE_SHIPPING_RISK");
    }
  } else if (observation.priceCents <= 15_000) {
    priceFitScore = 88;
    positiveFactors.push(`Observed price ($${priceDollars.toFixed(2)} ${observation.currency}) fits everyday curated commerce range.`);
  } else if (observation.priceCents <= 50_000) {
    priceFitScore = 70;
  } else {
    priceFitScore = 45;
    negativeFactors.push(`High-ticket price ($${priceDollars.toFixed(2)}) requires heightened provenance, warranty, and return reserves.`);
    if (!riskFlags.includes("HIGH_TICKET_PROVENANCE_REQUIRED")) {
      riskFlags.push("HIGH_TICKET_PROVENANCE_REQUIRED");
    }
  }

  // 3. Economics readiness (20%)
  const econ = observation.economics;
  let economicsScore = 0;
  for (const item of econ.missingInputs) {
    missingInformation.push(item);
  }

  if (econ.economicsState === "INCOMPLETE_ECONOMICS") {
    economicsScore = 0;
    negativeFactors.push("Unit economics are incomplete; missing commission and/or costs are kept unknown rather than treated as zero.");
    holdReasons.push("INCOMPLETE_ECONOMICS: verified affiliate commission or landed product/fulfillment/reserve costs are missing.");
  } else if (econ.economicsState === "KNOWN_NEGATIVE_CONTRIBUTION") {
    economicsScore = 0;
    negativeFactors.push(
      `Calculated contribution is non-positive (${((econ.grossContributionCents ?? 0) / 100).toFixed(2)} ${econ.currency}).`
    );
    holdReasons.push("KNOWN_NEGATIVE_CONTRIBUTION: supplied revenue and cost inputs produce zero or negative contribution.");
  } else if (econ.economicsState === "UNVERIFIED_ASSUMPTIONS") {
    const marginCap = clamp(Math.round((econ.grossMarginBps ?? 0) / 250), 10, 48);
    economicsScore = marginCap;
    negativeFactors.push("Positive contribution relies on unverified commission or cost assumptions.");
    holdReasons.push("UNVERIFIED_ECONOMICS_ASSUMPTIONS: commission and cost inputs require independent programme/supplier verification and Cost Layer 2.0 floor attestation.");
  } else {
    const marginPoints = clamp(Math.round((econ.grossMarginBps ?? 0) / 150), 25, 60);
    const dollarPoints = clamp(Math.round((econ.grossContributionCents ?? 0) / 25), 10, 40);
    economicsScore = clamp(marginPoints + dollarPoints, 40, 100);
    positiveFactors.push(
      `Verified positive unit contribution recorded (${((econ.grossContributionCents ?? 0) / 100).toFixed(2)} ${econ.currency}, ${((econ.grossMarginBps ?? 0) / 100).toFixed(1)}% margin basis) — not a retail price floor or publish guarantee.`
    );
  }

  // 4. Evidence quality (15%)
  const evidenceScoreMap: Record<TikTokEvidenceQuality, number> = {
    STRONG_INDEPENDENT_VERIFICATION: 95,
    AUTHORIZED_SINGLE_SOURCE: 76,
    OPERATOR_MANUAL_CAPTURE: 56,
    WEAK_MANUAL_EVIDENCE: 28,
  };
  const evidenceScore = evidenceScoreMap[observation.evidenceQuality];
  if (evidenceScore >= 75) {
    positiveFactors.push(`Evidence quality is ${observation.evidenceQuality.replaceAll("_", " ").toLowerCase()} (${evidenceScore}/100).`);
  } else if (evidenceScore <= 35) {
    negativeFactors.push("Weak manual evidence lowers observation confidence.");
    holdReasons.push("WEAK_EVIDENCE_QUALITY: corroborate with structured capture or authorized partner/supplier feed.");
  } else {
    negativeFactors.push("Manual operator capture has not been independently corroborated.");
  }

  // 5. Source authorization (10%)
  const sourceScore =
    observation.sourceAuthorizationState === "LIVE_AUTHORIZED_SOURCE"
      ? 92
      : observation.sourceAuthorizationState === "MANUAL_EVIDENCE"
        ? 55
        : 0;
  if (observation.sourceAuthorizationState === "LIVE_AUTHORIZED_SOURCE") {
    positiveFactors.push("Source is an authorized live integration.");
  } else if (observation.sourceAuthorizationState === "MANUAL_EVIDENCE") {
    negativeFactors.push("Source is manual operator evidence (live TikTok API is not connected).");
  } else {
    negativeFactors.push(`Source state is ${observation.sourceAuthorizationState}.`);
    holdReasons.push(`SOURCE_NOT_AUTHORIZED: source connection state is ${observation.sourceAuthorizationState}.`);
  }

  // 6. Observation freshness (10%)
  const freshness = classifyTikTokFreshness(
    observation.observedAt,
    now,
    observation.maxObservationAgeMs
  );
  if (freshness.state === "FRESH") {
    positiveFactors.push(`Observation is fresh (${freshness.ageHours}h old).`);
  } else if (freshness.state === "AGING") {
    negativeFactors.push(`Observation is aging (${freshness.ageHours}h old).`);
  } else if (freshness.state === "NEAR_EXPIRY") {
    negativeFactors.push(`Observation is near maximum age threshold (${freshness.ageHours}h old).`);
    holdReasons.push("OBSERVATION_NEAR_STALE_THRESHOLD: refresh demand evidence before qualification decisions.");
  } else {
    negativeFactors.push(`Observation is stale (${freshness.ageHours}h old exceeds max age).`);
    holdReasons.push("STALE_OBSERVATION_EVIDENCE: observation exceeded maximum allowed age.");
  }

  // 7. Metric completeness (10%)
  const avail = observation.metricAvailability;
  const unverifiedDiscount = avail.unverifiedKeys.length * 6;
  const metricCompletenessScore = clamp(avail.completenessPct - unverifiedDiscount, 0, 100);

  if (!observation.productCategory) {
    missingInformation.push("Product category was not supplied.");
  }
  for (const key of avail.missingKeys) {
    missingInformation.push(`Metric '${key}' is missing (not zero).`);
  }
  for (const key of avail.unavailableKeys) {
    missingInformation.push(`Metric '${key}' is unavailable from this source (not zero).`);
  }
  if (avail.unverifiedKeys.length > 0) {
    negativeFactors.push(
      `${avail.unverifiedKeys.length} metric(s) marked unverified (${avail.unverifiedKeys.join(", ")}).`
    );
    if (!riskFlags.includes("UNVERIFIED_METRICS_PRESENT")) {
      riskFlags.push("UNVERIFIED_METRICS_PRESENT");
    }
  }

  // Truth state conflict hold
  if (observation.truthState === "CONFLICT") {
    negativeFactors.push("Credible evidence conflicts across observations; Watchtower refuses to pick the more favorable figure.");
    holdReasons.push(
      `CREDIBLE_EVIDENCE_CONFLICT: ${observation.conflictReasons.join("; ") || "conflicting product/demand evidence requires human reconciliation."}`
    );
    if (!riskFlags.includes("CREDIBLE_EVIDENCE_CONFLICT")) {
      riskFlags.push("CREDIBLE_EVIDENCE_CONFLICT");
    }
  }

  // Risk penalty (up to 40 points deducted)
  let riskDeduction = 0;
  if (riskFlags.includes("RESTRICTED_CATEGORY_RISK")) {
    riskDeduction += 25;
    holdReasons.push("RESTRICTED_CATEGORY_RISK: product title or category matches restricted merchandise terms.");
  }
  if (riskFlags.includes("NON_USD_CURRENCY")) {
    riskDeduction += 10;
    holdReasons.push(`NON_USD_CURRENCY: observed currency ${observation.currency} requires US-first programme/route review.`);
  }
  if (riskFlags.includes("CREDIBLE_EVIDENCE_CONFLICT")) {
    riskDeduction += 18;
  }
  if (riskFlags.includes("UNVERIFIED_METRICS_PRESENT")) {
    riskDeduction += 5;
  }
  if (riskFlags.includes("LOW_HEADLINE_PRICE_SHIPPING_RISK")) {
    riskDeduction += 4;
  }
  if (riskFlags.includes("HIGH_TICKET_PROVENANCE_REQUIRED")) {
    riskDeduction += 6;
  }
  if (riskFlags.includes("ZERO_UNITS_SOLD_REPORTED")) {
    riskDeduction += 6;
  }
  riskDeduction = clamp(riskDeduction, 0, 40);

  const weightedRaw =
    demandScore * 0.25 +
    priceFitScore * 0.1 +
    economicsScore * 0.2 +
    evidenceScore * 0.15 +
    sourceScore * 0.1 +
    freshness.score * 0.1 +
    metricCompletenessScore * 0.1;

  const overallScore = clamp(Math.round(weightedRaw - riskDeduction), 0, 100);

  const confidenceScore = clamp(
    Math.round(
      evidenceScore * 0.35 +
        freshness.score * 0.25 +
        metricCompletenessScore * 0.2 +
        sourceScore * 0.2 -
        (observation.truthState === "CONFLICT" ? 25 : 0)
    ),
    0,
    100
  );

  const economicsKnownCount =
    econ.economicsState === "INCOMPLETE_ECONOMICS"
      ? [
          econ.verifiedAffiliateCommissionCents,
          econ.estimatedProductCostCents,
          econ.estimatedFulfillmentCostCents,
          econ.estimatedFeeReserveCents,
        ].filter((v) => v !== null).length
      : 4;
  const completenessPct = Math.round(
    ((avail.reportedCount + economicsKnownCount + (observation.productCategory ? 1 : 0)) /
      (avail.totalCount + 4 + 1)) *
      100
  );

  const observationEligibleForQualificationReview =
    freshness.state !== "STALE" &&
    freshness.state !== "NEAR_EXPIRY" &&
    observation.truthState !== "CONFLICT" &&
    econ.economicsState === "KNOWN_POSITIVE_CONTRIBUTION" &&
    !riskFlags.includes("RESTRICTED_CATEGORY_RISK") &&
    !riskFlags.includes("NON_USD_CURRENCY") &&
    evidenceScore > 35;

  // Non-negotiable gate: TikTok demand observation NEVER authorizes affiliate promotion,
  // import, publication, storefront placement, alerts, purchases, or ad spend.
  holdReasons.push(
    "COMMERCIAL_AUTHORIZATION_GATE: TikTok demand observations do not grant affiliate approval, product import, publication, storefront placement, image rights, customer alerts, or spend authority."
  );

  const explanation = [
    `Observation score ${overallScore}/100 (confidence ${confidenceScore}%, completeness ${completenessPct}%).`,
    `Demand evidence contributed ${demandScore}/100 across ${avail.reportedCount}/${avail.totalCount} explicitly reported metric(s).`,
    `Economics state is ${econ.economicsState}${
      econ.grossContributionCents === null
        ? " (contribution not calculated because commission/cost inputs are missing)"
        : ` (${(econ.grossContributionCents / 100).toFixed(2)} ${econ.currency} ${
            econ.assumptionsVerified ? "verified input basis" : "unverified estimate, not guaranteed"
          })`
    }.`,
    `Truth state is ${observation.truthState}; commercial actions remain HELD behind separate affiliate/supplier authorization and Product Readiness gates.`,
  ].join(" ");

  return {
    overallScore,
    confidenceScore,
    completenessPct,
    freshnessState: freshness.state,
    ageHours: freshness.ageHours,
    dimensions: {
      demandEvidence: {
        score: demandScore,
        weightPct: 25,
        detail: `${avail.reportedPositiveKeys.length} positive and ${avail.reportedZeroKeys.length} explicit-zero metric(s); ${avail.missingKeys.length} missing, ${avail.unavailableKeys.length} unavailable.`,
      },
      priceFit: {
        score: priceFitScore,
        weightPct: 10,
        detail: `Observed price ${(observation.priceCents / 100).toFixed(2)} ${observation.currency}.`,
      },
      economicsReadiness: {
        score: economicsScore,
        weightPct: 20,
        detail: `State ${econ.economicsState}${econ.missingInputs.length ? ` (${econ.missingInputs.length} missing input(s))` : ""}.`,
      },
      evidenceQuality: {
        score: evidenceScore,
        weightPct: 15,
        detail: `Classified as ${observation.evidenceQuality}.`,
      },
      sourceAuthorization: {
        score: sourceScore,
        weightPct: 10,
        detail: `Source state ${observation.sourceAuthorizationState}.`,
      },
      freshness: {
        score: freshness.score,
        weightPct: 10,
        detail: `${freshness.state} (${freshness.ageHours}h old).`,
      },
      metricCompleteness: {
        score: metricCompletenessScore,
        weightPct: 10,
        detail: `${avail.completenessPct}% reported metric coverage${avail.unverifiedKeys.length ? `, ${avail.unverifiedKeys.length} unverified` : ""}.`,
      },
      riskPenalty: {
        pointsDeducted: riskDeduction,
        maxDeduction: 40,
        detail: riskFlags.length ? `Flags: ${riskFlags.join(", ")}` : "No additional risk penalty.",
      },
    },
    positiveFactors,
    negativeFactors,
    missingInformation,
    holdReasons,
    riskFlags,
    holdStatus: "HELD",
    observationEligibleForQualificationReview,
    commercialAuthorizationGate: "BLOCKED_OBSERVATION_DOES_NOT_GRANT_COMMERCIAL_AUTHORITY",
    explanation,
  };
}
