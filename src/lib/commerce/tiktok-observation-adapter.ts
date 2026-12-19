import { createHash } from "node:crypto";
import type { WatchtowerSignalInput } from "../watchtower/signal-policy.ts";
import {
  isTrustedServerVerificationAttestation,
  type ActionReceiptVerificationRecord,
  type ServerVerificationAttestation,
} from "../watchtower/tiktok-receipt-verifier.ts";
import {
  classifyTikTokFreshness,
  evaluateTikTokObservationEconomics,
  scoreTikTokObservation,
  TikTokEconomicsValidationError,
  type NormalizedTikTokEconomics,
  type NormalizedTikTokMetric,
  type TikTokConnectionState,
  type TikTokEconomicsInput,
  type TikTokEvidenceQuality,
  type TikTokFreshnessState,
  type TikTokMetricState,
  type TikTokObservationScore,
} from "./tiktok-observation-scoring.ts";

export {
  classifyTikTokFreshness,
  evaluateTikTokObservationEconomics,
  scoreTikTokObservation,
  TikTokEconomicsValidationError,
  type NormalizedTikTokEconomics,
  type NormalizedTikTokMetric,
  type TikTokConnectionState,
  type TikTokEconomicsInput,
  type TikTokEvidenceQuality,
  type TikTokFreshnessState,
  type TikTokMetricState,
  type TikTokObservationScore,
};

export const TIKTOK_MAX_OBSERVATION_AGE_HOURS = 72;
export const TIKTOK_MAX_OBSERVATION_AGE_MS =
  TIKTOK_MAX_OBSERVATION_AGE_HOURS * 60 * 60 * 1000;
export const TIKTOK_EARLIEST_PLAUSIBLE_OBSERVATION_MS = Date.parse(
  "2020-01-01T00:00:00.000Z"
);

export const TIKTOK_ALLOWED_PRODUCT_HOSTS = [
  "tiktok.com",
  "www.tiktok.com",
  "shop.tiktok.com",
  "m.tiktok.com",
  "seller-us.tiktok.com",
  "affiliate.tiktok.com",
] as const;

export const TIKTOK_SUPPORTED_CURRENCIES = [
  "USD",
  "CAD",
  "GBP",
  "EUR",
  "AUD",
] as const;

export const TIKTOK_SOURCE_TYPES = [
  "OFFICIAL_TIKTOK_API",
  "AUTHORIZED_PARTNER_FEED",
  "MANUAL_EVIDENCE",
] as const;

export type TikTokSourceType = (typeof TIKTOK_SOURCE_TYPES)[number];

export type TikTokRuntimeConnectorAttestation = {
  officialApiAuthorized?: boolean;
  officialApiVerified?: boolean;
  partnerFeedAuthorized?: boolean;
  partnerFeedVerified?: boolean;
  tiktokShopActivated?: boolean;
  tiktokShopVerified?: boolean;
};

export type TikTokDataAccessReport = {
  overallState: TikTokConnectionState;
  liveApiState: TikTokConnectionState;
  partnerFeedState: TikTokConnectionState;
  tiktokShopState: TikTokConnectionState;
  manualWorkflowState: "MANUAL_EVIDENCE";
  activeSourceMode: "LIVE_AUTHORIZED_SOURCE" | "MANUAL_EVIDENCE";
  liveRetrievalAvailable: boolean;
  tiktokShopConnected: boolean;
  summary: string;
  unavailableCapabilities: string[];
};

const DEMAND_METRIC_KEYS = [
  "unitsSold",
  "orderVelocityPerDay",
  "gmvCents",
  "activeCreatorCount",
  "trendIndex",
] as const;

const ENGAGEMENT_METRIC_KEYS = [
  "viewCount",
  "likeCount",
  "commentCount",
  "shareCount",
  "saveCount",
] as const;

type DemandMetricKey = (typeof DEMAND_METRIC_KEYS)[number];
type EngagementMetricKey = (typeof ENGAGEMENT_METRIC_KEYS)[number];

const PROHIBITED_MERCHANDISE_PATTERN =
  /\b(vape|cbd|thc|alcohol|beer|wine|knife|weapon|firearm|ammunition|medicine|prescription|supplement|tobacco|adult|counterfeit|replica)\b/i;

const STRIPPED_TRACKING_PARAMS = new Set([
  "_r",
  "_t",
  "checksum",
  "is_from_webapp",
  "sec_uid",
  "sender_device",
  "sender_web_id",
  "share_app_id",
  "share_author_id",
  "share_item_id",
  "share_link_id",
  "timestamp",
  "u_code",
  "utm_campaign",
  "utm_content",
  "utm_medium",
  "utm_source",
  "utm_term",
]);

const UNSAFE_URL_PARAM_FRAGMENTS = [
  "token",
  "secret",
  "password",
  "passwd",
  "session",
  "cookie",
  "auth",
  "credential",
  "bearer",
  "apikey",
  "api_key",
  "accesskey",
  "access_key",
  "private",
  "signature",
  "sig",
  "mstoken",
  "ttwid",
  "xbogus",
  "verifyfp",
  "webid",
  "deviceid",
  "device_id",
  "email",
  "phone",
  "address",
  "ssn",
  "jwt",
  "oauth",
  "userid",
  "user_id",
  "customerid",
  "customer_id",
];

function isUnsafePublicUrlParam(key: string, value: string): boolean {
  const normalizedKey = key.toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (
    UNSAFE_URL_PARAM_FRAGMENTS.some((fragment) =>
      normalizedKey.includes(fragment)
    )
  ) {
    return true;
  }
  const trimmedVal = value.trim();
  if (/^Bearer\s+/i.test(trimmedVal) || /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(trimmedVal)) {
    return true;
  }
  return false;
}

export class TikTokObservationValidationError extends Error {
  readonly code: string;
  readonly reasons: string[];

  constructor(code: string, message: string, reasons?: string[]) {
    super(message);
    this.name = "TikTokObservationValidationError";
    this.code = code;
    this.reasons = reasons && reasons.length > 0 ? reasons : [message];
  }
}

export type CrediblePriorObservation = {
  evidenceRef: string;
  observedAt: string;
  priceCents?: number | null;
  currency?: string | null;
  unitsSold?: number | null;
};

export type NormalizedTikTokObservation = {
  schemaVersion: "ACRE_ERA_TIKTOK_OBSERVATION_R0";
  signalKey: string;
  providerIdentity: "tiktok";
  declaredProviderScope: "tiktok" | "tiktok-shop";
  sourceType: TikTokSourceType;
  sourceIdentity: string;
  watchtowerSourceKind: "OFFICIAL_API" | "PARTNER_FEED" | "MANUAL_EVIDENCE";
  sourceAuthorizationState: TikTokConnectionState;
  externalProductId: string;
  canonicalProductId: string;
  canonicalProductKey: string;
  productName: string;
  productUrl: string;
  productCategory: string | null;
  price: number;
  priceCents: number;
  currency: (typeof TIKTOK_SUPPORTED_CURRENCIES)[number];
  demandMetrics: Record<DemandMetricKey, NormalizedTikTokMetric>;
  engagementMetrics: Record<EngagementMetricKey, NormalizedTikTokMetric>;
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
  observedAt: string;
  expiresAt: string;
  ageMs: number;
  maxObservationAgeMs: number;
  freshnessState: TikTokFreshnessState;
  evidenceRef: string;
  verificationEvidenceRef: string | null;
  operatorCaptureNote: string | null;
  evidenceQuality: TikTokEvidenceQuality;
  truthState: "OBSERVED" | "VERIFIED" | "CONFLICT";
  conflictReasons: string[];
  economics: NormalizedTikTokEconomics;
  riskFlags: string[];
  imageDisplayAuthorized: false;
  commercialAuthority: {
    affiliatePromotionAuthorized: false;
    productImportAuthorized: false;
    productPublicationAuthorized: false;
    storefrontPlacementAuthorized: false;
    customerNotificationAuthorized: false;
    purchaseAuthorized: false;
    advertisingSpendAuthorized: false;
  };
};

export function inspectTikTokDataAccess(
  env: Record<string, string | undefined> = process.env,
  attestation?: TikTokRuntimeConnectorAttestation
): TikTokDataAccessReport {
  const hasAnyApiEnvHint = Boolean(
    env.TIKTOK_OFFICIAL_API_TOKEN ||
      env.TIKTOK_API_ACCESS_TOKEN ||
      env.TIKTOK_SHOP_APP_KEY ||
      env.TIKTOK_SHOP_APP_SECRET ||
      env.TIKTOK_CLIENT_KEY
  );
  const hasAnyPartnerFeedEnvHint = Boolean(
    env.TIKTOK_PARTNER_FEED_TOKEN || env.TIKTOK_PARTNER_FEED_URL
  );

  // Presence of an environment variable never proves an authorized live connection.
  const officialLiveReady =
    attestation?.officialApiAuthorized === true &&
    attestation?.officialApiVerified === true;
  const partnerFeedReady =
    attestation?.partnerFeedAuthorized === true &&
    attestation?.partnerFeedVerified === true;
  const tiktokShopReady =
    attestation?.tiktokShopActivated === true &&
    attestation?.tiktokShopVerified === true;

  const liveApiState: TikTokConnectionState = officialLiveReady
    ? "LIVE_AUTHORIZED_SOURCE"
    : hasAnyApiEnvHint
      ? "NOT_VERIFIED"
      : "NOT_CONNECTED";

  const partnerFeedState: TikTokConnectionState = partnerFeedReady
    ? "LIVE_AUTHORIZED_SOURCE"
    : hasAnyPartnerFeedEnvHint
      ? "NOT_VERIFIED"
      : "UNAVAILABLE";

  const tiktokShopState: TikTokConnectionState = tiktokShopReady
    ? "LIVE_AUTHORIZED_SOURCE"
    : hasAnyApiEnvHint
      ? "NOT_VERIFIED"
      : "NOT_CONNECTED";

  const liveRetrievalAvailable = officialLiveReady || partnerFeedReady;
  const overallState: TikTokConnectionState = liveRetrievalAvailable
    ? "LIVE_AUTHORIZED_SOURCE"
    : liveApiState === "NOT_VERIFIED" || partnerFeedState === "NOT_VERIFIED"
      ? "NOT_VERIFIED"
      : "NOT_CONNECTED";

  const unavailableCapabilities: string[] = [];
  if (!officialLiveReady) {
    unavailableCapabilities.push(
      liveApiState === "NOT_VERIFIED"
        ? "Official TikTok API credentials are not verified by an active qualified connector."
        : "Official TikTok API is not connected."
    );
  }
  if (!partnerFeedReady) {
    unavailableCapabilities.push(
      partnerFeedState === "NOT_VERIFIED"
        ? "Partner TikTok data feed credentials are not verified."
        : "Authorized TikTok partner data feed is unavailable."
    );
  }
  if (!tiktokShopReady) {
    unavailableCapabilities.push(
      "TikTok Shop is not connected or activated (@acreera organic profile claim does not grant TikTok Shop or catalog API authority)."
    );
  }

  const summary = liveRetrievalAvailable
    ? "Authorized live TikTok data integration is verified for read-only demand observation."
    : overallState === "NOT_VERIFIED"
      ? "TikTok environment values were detected without verified connector qualification; live retrieval remains disabled and observations must enter as MANUAL_EVIDENCE."
      : "No authorized live TikTok API, partner feed, or TikTok Shop integration is connected. Use MANUAL_EVIDENCE for operator-captured demand observations.";

  return {
    overallState,
    liveApiState,
    partnerFeedState,
    tiktokShopState,
    manualWorkflowState: "MANUAL_EVIDENCE",
    activeSourceMode: liveRetrievalAvailable
      ? "LIVE_AUTHORIZED_SOURCE"
      : "MANUAL_EVIDENCE",
    liveRetrievalAvailable,
    tiktokShopConnected: tiktokShopReady,
    summary,
    unavailableCapabilities,
  };
}

function hasControlChars(value: string): boolean {
  return /[\u0000-\u001F\u007F]/.test(value);
}

function collapseSpaces(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function normalizeProvider(raw: unknown): {
  providerIdentity: "tiktok";
  declaredProviderScope: "tiktok" | "tiktok-shop";
} {
  if (typeof raw !== "string" || !raw.trim() || hasControlChars(raw)) {
    throw new TikTokObservationValidationError(
      "TIKTOK_PROVIDER_IDENTITY_INVALID",
      "Provider identity must be 'tiktok' or 'tiktok-shop'."
    );
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "tiktok") {
    return { providerIdentity: "tiktok", declaredProviderScope: "tiktok" };
  }
  if (normalized === "tiktok-shop" || normalized === "tiktok_shop") {
    return { providerIdentity: "tiktok", declaredProviderScope: "tiktok-shop" };
  }
  throw new TikTokObservationValidationError(
    "TIKTOK_PROVIDER_IDENTITY_INVALID",
    `Unsupported provider identity '${normalized.slice(0, 40)}'; expected 'tiktok' or 'tiktok-shop'.`
  );
}

function normalizeSource(
  rawSourceType: unknown,
  rawSourceIdentity: unknown,
  dataAccess: TikTokDataAccessReport
): {
  sourceType: TikTokSourceType;
  sourceIdentity: string;
  watchtowerSourceKind: "OFFICIAL_API" | "PARTNER_FEED" | "MANUAL_EVIDENCE";
  sourceAuthorizationState: TikTokConnectionState;
} {
  if (typeof rawSourceType !== "string" || !rawSourceType.trim()) {
    throw new TikTokObservationValidationError(
      "TIKTOK_SOURCE_TYPE_UNSUPPORTED",
      "A TikTok observation sourceType is required."
    );
  }
  const sourceTypeCandidate = rawSourceType.trim().toUpperCase();

  if (
    /(SCRAPE|COOKIE|SESSION|BYPASS|UNOFFICIAL|EXTENSION|HAR_DUMP|HEADLESS|PROXY)/.test(
      sourceTypeCandidate
    )
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_SOURCE_UNAUTHORIZED",
      "Scraping, session-cookie extraction, and unofficial TikTok sources are strictly prohibited."
    );
  }

  if (
    !TIKTOK_SOURCE_TYPES.includes(sourceTypeCandidate as TikTokSourceType)
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_SOURCE_TYPE_UNSUPPORTED",
      `Unsupported TikTok source type '${sourceTypeCandidate.slice(0, 40)}'.`
    );
  }
  const sourceType = sourceTypeCandidate as TikTokSourceType;

  if (
    typeof rawSourceIdentity !== "string" ||
    !rawSourceIdentity.trim() ||
    hasControlChars(rawSourceIdentity)
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_SOURCE_IDENTITY_INVALID",
      "Source identity is required."
    );
  }
  const sourceIdentity = rawSourceIdentity.trim().toLowerCase();
  if (
    sourceIdentity.length < 3 ||
    sourceIdentity.length > 120 ||
    sourceIdentity.includes("..") ||
    !/^[a-z0-9][a-z0-9._:-]{2,119}$/.test(sourceIdentity)
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_SOURCE_IDENTITY_INVALID",
      "Source identity must be 3–120 characters using [a-z0-9._:-] with no traversal segments."
    );
  }

  if (
    /(scrape|cookie|session|unofficial|bypass)/.test(sourceIdentity)
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_SOURCE_UNAUTHORIZED",
      "Source identity indicates an unauthorized scraping or session-cookie source."
    );
  }

  if (sourceType === "OFFICIAL_TIKTOK_API") {
    if (dataAccess.liveApiState !== "LIVE_AUTHORIZED_SOURCE") {
      throw new TikTokObservationValidationError(
        "TIKTOK_LIVE_SOURCE_NOT_AUTHORIZED",
        `Official TikTok API source cannot be used while live API state is ${dataAccess.liveApiState}. Never submit manual observations as live API data.`
      );
    }
    if (sourceIdentity.startsWith("manual:") || sourceIdentity.startsWith("operator:")) {
      throw new TikTokObservationValidationError(
        "TIKTOK_SOURCE_IDENTITY_INVALID",
        "Official API observation cannot use a manual operator source identity."
      );
    }
    return {
      sourceType,
      sourceIdentity,
      watchtowerSourceKind: "OFFICIAL_API",
      sourceAuthorizationState: "LIVE_AUTHORIZED_SOURCE",
    };
  }

  if (sourceType === "AUTHORIZED_PARTNER_FEED") {
    if (dataAccess.partnerFeedState !== "LIVE_AUTHORIZED_SOURCE") {
      throw new TikTokObservationValidationError(
        "TIKTOK_LIVE_SOURCE_NOT_AUTHORIZED",
        `Authorized TikTok partner feed cannot be used while partner feed state is ${dataAccess.partnerFeedState}.`
      );
    }
    if (sourceIdentity.startsWith("manual:") || sourceIdentity.startsWith("operator:")) {
      throw new TikTokObservationValidationError(
        "TIKTOK_SOURCE_IDENTITY_INVALID",
        "Partner feed observation cannot use a manual operator source identity."
      );
    }
    return {
      sourceType,
      sourceIdentity,
      watchtowerSourceKind: "PARTNER_FEED",
      sourceAuthorizationState: "LIVE_AUTHORIZED_SOURCE",
    };
  }

  if (
    sourceIdentity.startsWith("tiktok-api:") ||
    sourceIdentity.startsWith("official-api:") ||
    sourceIdentity.startsWith("partner-feed:")
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_SOURCE_IDENTITY_INVALID",
      "Manual evidence observation cannot claim a live API or partner feed source identity."
    );
  }

  return {
    sourceType: "MANUAL_EVIDENCE",
    sourceIdentity,
    watchtowerSourceKind: "MANUAL_EVIDENCE",
    sourceAuthorizationState: "MANUAL_EVIDENCE",
  };
}

export function normalizeProductIdentity(rawProductId: unknown): {
  externalProductId: string;
  canonicalProductId: string;
  canonicalProductKey: string;
} {
  if (
    typeof rawProductId !== "string" ||
    !rawProductId.trim() ||
    hasControlChars(rawProductId)
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_PRODUCT_IDENTITY_INVALID",
      "Product identity (productId) is required."
    );
  }
  const externalProductId = rawProductId.trim();
  if (
    externalProductId.length < 2 ||
    externalProductId.length > 100 ||
    externalProductId.includes("..") ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{1,99}$/.test(externalProductId)
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_PRODUCT_IDENTITY_INVALID",
      "Product identity must be 2–100 characters using [A-Za-z0-9._-]."
    );
  }
  const canonicalProductId = externalProductId.toLowerCase();
  return {
    externalProductId,
    canonicalProductId,
    canonicalProductKey: `tiktok:product:${canonicalProductId}`,
  };
}

function normalizeProductName(rawName: unknown): string {
  if (typeof rawName !== "string" || hasControlChars(rawName)) {
    throw new TikTokObservationValidationError(
      "TIKTOK_PRODUCT_NAME_INVALID",
      "Product name must be a valid non-empty string."
    );
  }
  const cleaned = collapseSpaces(rawName);
  if (
    cleaned.length < 3 ||
    cleaned.length > 255 ||
    (cleaned.match(/[A-Za-z0-9]/g)?.length ?? 0) < 2
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_PRODUCT_NAME_INVALID",
      "Product name must be 3–255 characters and contain readable alphanumeric text."
    );
  }
  return cleaned;
}

export function normalizeTikTokProductUrl(rawUrl: unknown): string {
  if (
    typeof rawUrl !== "string" ||
    !rawUrl.trim() ||
    rawUrl.trim().length > 1500 ||
    hasControlChars(rawUrl)
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_PRODUCT_URL_INVALID",
      "Product URL must be a valid HTTPS TikTok URL (max 1500 chars)."
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new TikTokObservationValidationError(
      "TIKTOK_PRODUCT_URL_INVALID",
      "Product URL is not a valid URL."
    );
  }

  if (parsed.protocol !== "https:") {
    throw new TikTokObservationValidationError(
      "TIKTOK_PRODUCT_URL_INVALID",
      "Product URL must use HTTPS."
    );
  }

  if (parsed.username || parsed.password || parsed.port) {
    throw new TikTokObservationValidationError(
      "TIKTOK_PRODUCT_URL_INVALID",
      "Product URL must not embed credentials or non-standard ports."
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !TIKTOK_ALLOWED_PRODUCT_HOSTS.includes(
      host as (typeof TIKTOK_ALLOWED_PRODUCT_HOSTS)[number]
    )
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_PRODUCT_URL_HOST_UNSUPPORTED",
      `Unsupported product URL host '${host}'; only approved TikTok hosts are allowed.`
    );
  }

  const normalizedPath = parsed.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  if (!normalizedPath || normalizedPath === "/" || normalizedPath.includes("..")) {
    throw new TikTokObservationValidationError(
      "TIKTOK_PRODUCT_URL_INVALID",
      "Product URL must reference a specific TikTok product or post path."
    );
  }

  const keptParams: Array<[string, string]> = [];
  for (const [key, val] of parsed.searchParams.entries()) {
    if (
      !STRIPPED_TRACKING_PARAMS.has(key.toLowerCase()) &&
      !isUnsafePublicUrlParam(key, val)
    ) {
      keptParams.push([key, val]);
    }
  }
  keptParams.sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv));

  const canonical = new URL(`https://${host}${normalizedPath}`);
  canonical.hash = "";
  for (const [key, val] of keptParams) {
    canonical.searchParams.append(key, val);
  }
  return canonical.toString();
}

function normalizeCategory(rawCategory: unknown): string | null {
  if (rawCategory === undefined || rawCategory === null || rawCategory === "") {
    return null;
  }
  if (typeof rawCategory !== "string" || hasControlChars(rawCategory)) {
    throw new TikTokObservationValidationError(
      "TIKTOK_CATEGORY_INVALID",
      "Product category must be a string when supplied."
    );
  }
  const cleaned = collapseSpaces(rawCategory);
  if (!cleaned) return null;
  if (cleaned.length < 2 || cleaned.length > 120) {
    throw new TikTokObservationValidationError(
      "TIKTOK_CATEGORY_INVALID",
      "Product category must be 2–120 characters when supplied."
    );
  }
  return cleaned;
}

function normalizeCurrency(
  rawCurrency: unknown
): (typeof TIKTOK_SUPPORTED_CURRENCIES)[number] {
  if (typeof rawCurrency !== "string" || !rawCurrency.trim()) {
    throw new TikTokObservationValidationError(
      "TIKTOK_CURRENCY_INVALID",
      "Currency code is required."
    );
  }
  const code = rawCurrency.trim().toUpperCase();
  if (
    !TIKTOK_SUPPORTED_CURRENCIES.includes(
      code as (typeof TIKTOK_SUPPORTED_CURRENCIES)[number]
    )
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_CURRENCY_INVALID",
      `Unsupported or invalid ISO currency code '${code.slice(0, 12)}'.`
    );
  }
  return code as (typeof TIKTOK_SUPPORTED_CURRENCIES)[number];
}

function normalizePrice(
  rawPrice: unknown,
  rawPriceCents: unknown
): { price: number; priceCents: number } {
  const hasPrice = rawPrice !== undefined && rawPrice !== null && rawPrice !== "";
  const hasPriceCents =
    rawPriceCents !== undefined && rawPriceCents !== null && rawPriceCents !== "";

  if (!hasPrice && !hasPriceCents) {
    throw new TikTokObservationValidationError(
      "TIKTOK_PRICE_INVALID",
      "A positive product price is required."
    );
  }

  let fromDollarsCents: number | null = null;
  if (hasPrice) {
    if (typeof rawPrice === "boolean" || typeof rawPrice === "object") {
      throw new TikTokObservationValidationError(
        "TIKTOK_PRICE_INVALID",
        "Product price must be a positive number."
      );
    }
    const text = String(rawPrice).trim();
    if (!/^\d+(\.\d{1,2})?$/.test(text)) {
      throw new TikTokObservationValidationError(
        "TIKTOK_PRICE_INVALID",
        "Product price must be a positive amount with at most 2 decimal places."
      );
    }
    const parsed = Number(text);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 100_000) {
      throw new TikTokObservationValidationError(
        "TIKTOK_PRICE_INVALID",
        "Product price must be greater than 0 and at most 100,000.00."
      );
    }
    fromDollarsCents = Math.round(parsed * 100);
  }

  let fromExplicitCents: number | null = null;
  if (hasPriceCents) {
    if (typeof rawPriceCents === "boolean" || typeof rawPriceCents === "object") {
      throw new TikTokObservationValidationError(
        "TIKTOK_PRICE_INVALID",
        "priceCents must be a positive integer."
      );
    }
    const parsedCents =
      typeof rawPriceCents === "number"
        ? rawPriceCents
        : Number(String(rawPriceCents).trim());
    if (
      !Number.isFinite(parsedCents) ||
      !Number.isInteger(parsedCents) ||
      parsedCents <= 0 ||
      parsedCents > 10_000_000
    ) {
      throw new TikTokObservationValidationError(
        "TIKTOK_PRICE_INVALID",
        "priceCents must be a positive integer up to 10,000,000."
      );
    }
    fromExplicitCents = parsedCents;
  }

  if (
    fromDollarsCents !== null &&
    fromExplicitCents !== null &&
    fromDollarsCents !== fromExplicitCents
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_PRICE_INVALID",
      "price and priceCents disagree."
    );
  }

  const priceCents = (fromExplicitCents ?? fromDollarsCents) as number;
  return {
    price: Number((priceCents / 100).toFixed(2)),
    priceCents,
  };
}

type MetricSpec = {
  integerOnly: boolean;
  maxValue: number;
};

const METRIC_SPECS: Record<DemandMetricKey | EngagementMetricKey, MetricSpec> = {
  unitsSold: { integerOnly: true, maxValue: 500_000_000 },
  orderVelocityPerDay: { integerOnly: false, maxValue: 10_000_000 },
  gmvCents: { integerOnly: true, maxValue: 100_000_000_000 },
  activeCreatorCount: { integerOnly: true, maxValue: 50_000_000 },
  trendIndex: { integerOnly: false, maxValue: 100 },
  viewCount: { integerOnly: true, maxValue: 50_000_000_000 },
  likeCount: { integerOnly: true, maxValue: 10_000_000_000 },
  commentCount: { integerOnly: true, maxValue: 1_000_000_000 },
  shareCount: { integerOnly: true, maxValue: 1_000_000_000 },
  saveCount: { integerOnly: true, maxValue: 1_000_000_000 },
};

function parseMetricNumericValue(
  rawValue: unknown,
  metricKey: DemandMetricKey | EngagementMetricKey
): number {
  if (
    typeof rawValue === "boolean" ||
    rawValue === null ||
    rawValue === undefined ||
    rawValue === "" ||
    typeof rawValue === "object"
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_METRIC_VALUE_INVALID",
      `Metric '${metricKey}' has an invalid value.`
    );
  }

  const text = typeof rawValue === "string" ? rawValue.trim() : String(rawValue);
  if (!text) {
    throw new TikTokObservationValidationError(
      "TIKTOK_METRIC_VALUE_INVALID",
      `Metric '${metricKey}' cannot be empty when a numeric value is declared.`
    );
  }

  const numeric = typeof rawValue === "number" ? rawValue : Number(text);
  if (!Number.isFinite(numeric)) {
    throw new TikTokObservationValidationError(
      "TIKTOK_METRIC_VALUE_INVALID",
      `Metric '${metricKey}' must be a finite number.`
    );
  }
  if (numeric < 0) {
    throw new TikTokObservationValidationError(
      "TIKTOK_METRIC_NEGATIVE_INVALID",
      `Metric '${metricKey}' cannot be negative (${numeric}).`
    );
  }

  const spec = METRIC_SPECS[metricKey];
  if (spec.integerOnly && !Number.isInteger(numeric)) {
    throw new TikTokObservationValidationError(
      "TIKTOK_METRIC_VALUE_INVALID",
      `Metric '${metricKey}' must be a whole integer count.`
    );
  }
  if (numeric > spec.maxValue) {
    throw new TikTokObservationValidationError(
      "TIKTOK_METRIC_VALUE_INVALID",
      `Metric '${metricKey}' exceeds maximum supported range (${spec.maxValue}).`
    );
  }

  return spec.integerOnly ? numeric : Math.round(numeric * 100) / 100;
}

function normalizeSingleMetric(
  rawMetric: unknown,
  metricKey: DemandMetricKey | EngagementMetricKey,
  observationVerified: boolean
): NormalizedTikTokMetric {
  // Never convert missing data into zero.
  if (rawMetric === undefined || rawMetric === null || rawMetric === "") {
    return {
      state: "MISSING",
      value: null,
      verified: false,
      verificationState: "NOT_APPLICABLE",
    };
  }

  if (typeof rawMetric === "string") {
    const upper = rawMetric.trim().toUpperCase();
    if (upper === "MISSING") {
      return {
        state: "MISSING",
        value: null,
        verified: false,
        verificationState: "NOT_APPLICABLE",
      };
    }
    if (upper === "UNAVAILABLE") {
      return {
        state: "UNAVAILABLE",
        value: null,
        verified: false,
        verificationState: "NOT_APPLICABLE",
      };
    }
    if (upper === "UNVERIFIED") {
      return {
        state: "UNVERIFIED",
        value: null,
        verified: false,
        verificationState: "NOT_INDEPENDENTLY_VERIFIED",
      };
    }
    const parsed = parseMetricNumericValue(rawMetric, metricKey);
    return {
      state: parsed === 0 ? "REPORTED_ZERO" : "REPORTED_POSITIVE",
      value: parsed,
      verified: observationVerified,
      verificationState: observationVerified
        ? "VERIFIED"
        : "NOT_INDEPENDENTLY_VERIFIED",
    };
  }

  if (typeof rawMetric === "number") {
    const parsed = parseMetricNumericValue(rawMetric, metricKey);
    return {
      state: parsed === 0 ? "REPORTED_ZERO" : "REPORTED_POSITIVE",
      value: parsed,
      verified: observationVerified,
      verificationState: observationVerified
        ? "VERIFIED"
        : "NOT_INDEPENDENTLY_VERIFIED",
    };
  }

  if (typeof rawMetric === "object" && !Array.isArray(rawMetric)) {
    const obj = rawMetric as Record<string, unknown>;
    const declaredState =
      typeof obj.state === "string" ? obj.state.trim().toUpperCase() : null;
    const hasExplicitValue =
      obj.value !== undefined && obj.value !== null && obj.value !== "";

    if (declaredState === "MISSING") {
      if (hasExplicitValue) {
        throw new TikTokObservationValidationError(
          "TIKTOK_METRIC_VALUE_INVALID",
          `Metric '${metricKey}' cannot declare state MISSING alongside a numeric value.`
        );
      }
      return {
        state: "MISSING",
        value: null,
        verified: false,
        verificationState: "NOT_APPLICABLE",
      };
    }

    if (declaredState === "UNAVAILABLE") {
      if (hasExplicitValue) {
        throw new TikTokObservationValidationError(
          "TIKTOK_METRIC_VALUE_INVALID",
          `Metric '${metricKey}' cannot declare state UNAVAILABLE alongside a numeric value.`
        );
      }
      return {
        state: "UNAVAILABLE",
        value: null,
        verified: false,
        verificationState: "NOT_APPLICABLE",
      };
    }

    if (
      declaredState === "UNVERIFIED" ||
      obj.unverified === true ||
      String(obj.verificationState || "").toUpperCase() === "UNVERIFIED"
    ) {
      const optionalVal = hasExplicitValue
        ? parseMetricNumericValue(obj.value, metricKey)
        : null;
      return {
        state: "UNVERIFIED",
        value: optionalVal,
        verified: false,
        verificationState: "NOT_INDEPENDENTLY_VERIFIED",
      };
    }

    if (!hasExplicitValue) {
      throw new TikTokObservationValidationError(
        "TIKTOK_METRIC_VALUE_INVALID",
        `Metric '${metricKey}' object must specify a valid state or numeric value.`
      );
    }

    const parsed = parseMetricNumericValue(obj.value, metricKey);
    if (declaredState === "REPORTED_ZERO" && parsed !== 0) {
      throw new TikTokObservationValidationError(
        "TIKTOK_METRIC_VALUE_INVALID",
        `Metric '${metricKey}' declared REPORTED_ZERO with non-zero value ${parsed}.`
      );
    }
    if (declaredState === "REPORTED_POSITIVE" && parsed <= 0) {
      throw new TikTokObservationValidationError(
        "TIKTOK_METRIC_VALUE_INVALID",
        `Metric '${metricKey}' declared REPORTED_POSITIVE with non-positive value ${parsed}.`
      );
    }
    if (
      declaredState &&
      declaredState !== "REPORTED_ZERO" &&
      declaredState !== "REPORTED_POSITIVE"
    ) {
      throw new TikTokObservationValidationError(
        "TIKTOK_METRIC_VALUE_INVALID",
        `Metric '${metricKey}' declared unsupported state '${declaredState}'.`
      );
    }

    const metricVerified = observationVerified && obj.verified !== false;
    return {
      state: parsed === 0 ? "REPORTED_ZERO" : "REPORTED_POSITIVE",
      value: parsed,
      verified: metricVerified,
      verificationState: metricVerified
        ? "VERIFIED"
        : "NOT_INDEPENDENTLY_VERIFIED",
    };
  }

  throw new TikTokObservationValidationError(
    "TIKTOK_METRIC_VALUE_INVALID",
    `Metric '${metricKey}' must be a number, status label, or metric descriptor object.`
  );
}

function normalizeObservedTimestamp(
  rawObservedAt: unknown,
  now: Date,
  maxObservationAgeMs: number
): { observedAt: Date; expiresAt: Date; ageMs: number } {
  if (
    typeof rawObservedAt !== "string" ||
    !rawObservedAt.trim() ||
    hasControlChars(rawObservedAt)
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_OBSERVATION_TIMESTAMP_INVALID",
      "observedAt ISO timestamp is required."
    );
  }
  const text = rawObservedAt.trim();
  // Require full ISO date-time with timezone designator to prevent ambiguous local-time drift.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/.test(text)) {
    throw new TikTokObservationValidationError(
      "TIKTOK_OBSERVATION_TIMESTAMP_INVALID",
      "observedAt must be a full ISO-8601 timestamp with timezone (e.g. 2026-12-14T18:00:00Z)."
    );
  }

  const observedAt = new Date(text);
  const observedMs = observedAt.getTime();
  if (!Number.isFinite(observedMs)) {
    throw new TikTokObservationValidationError(
      "TIKTOK_OBSERVATION_TIMESTAMP_INVALID",
      "observedAt is not a valid date."
    );
  }

  if (observedMs < TIKTOK_EARLIEST_PLAUSIBLE_OBSERVATION_MS) {
    throw new TikTokObservationValidationError(
      "TIKTOK_OBSERVATION_TIMESTAMP_IMPLAUSIBLE",
      "observedAt precedes plausible TikTok commerce observation range."
    );
  }

  if (observedMs > now.getTime()) {
    throw new TikTokObservationValidationError(
      "TIKTOK_OBSERVATION_TIMESTAMP_FUTURE",
      "Future observation timestamps are rejected."
    );
  }

  const ageMs = now.getTime() - observedMs;
  if (ageMs > maxObservationAgeMs) {
    const maxHours = Math.round((maxObservationAgeMs / 3_600_000) * 10) / 10;
    throw new TikTokObservationValidationError(
      "TIKTOK_OBSERVATION_STALE",
      `Observation is stale (${Math.round((ageMs / 3_600_000) * 10) / 10}h old exceeds maximum allowed age of ${maxHours}h).`
    );
  }

  const expiresAt = new Date(observedMs + maxObservationAgeMs);
  return { observedAt, expiresAt, ageMs };
}

function extractProductIdFromTikTokUrlPath(pathname: string): string | null {
  const match = pathname.match(/\/product\/([A-Za-z0-9._-]{2,100})(?:\/|$)/i);
  return match ? match[1].toLowerCase() : null;
}

export function validateTikTokEvidenceReference(
  rawEvidenceRef: unknown,
  sourceType: TikTokSourceType,
  canonicalProductId: string,
  fieldLabel = "evidenceRef"
): { normalizedRef: string; isStructuredCapture: boolean } {
  if (
    typeof rawEvidenceRef !== "string" ||
    !rawEvidenceRef.trim() ||
    hasControlChars(rawEvidenceRef)
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_EVIDENCE_REQUIRED",
      `${fieldLabel} is required.`
    );
  }
  const ref = rawEvidenceRef.trim();
  if (ref.length < 12 || ref.length > 1500) {
    throw new TikTokObservationValidationError(
      "TIKTOK_EVIDENCE_INVALID",
      `${fieldLabel} must be 12–1500 characters.`
    );
  }

  if (ref.startsWith("https://")) {
    let parsed: URL;
    try {
      parsed = new URL(ref);
    } catch {
      throw new TikTokObservationValidationError(
        "TIKTOK_EVIDENCE_INVALID",
        `${fieldLabel} URL is malformed.`
      );
    }
    if (parsed.username || parsed.password || parsed.port) {
      throw new TikTokObservationValidationError(
        "TIKTOK_EVIDENCE_INVALID",
        `${fieldLabel} URL must not include credentials or custom ports.`
      );
    }
    const host = parsed.hostname.toLowerCase();
    if (
      !TIKTOK_ALLOWED_PRODUCT_HOSTS.includes(
        host as (typeof TIKTOK_ALLOWED_PRODUCT_HOSTS)[number]
      )
    ) {
      throw new TikTokObservationValidationError(
        "TIKTOK_EVIDENCE_INVALID",
        `Untrusted evidence host '${host}'; evidence URLs must point to an approved TikTok domain.`
      );
    }
    if (!parsed.pathname || parsed.pathname === "/" || parsed.pathname.includes("..")) {
      throw new TikTokObservationValidationError(
        "TIKTOK_EVIDENCE_INVALID",
        `${fieldLabel} URL must reference a specific product or capture path.`
      );
    }
    const embeddedProductId = extractProductIdFromTikTokUrlPath(parsed.pathname);
    if (embeddedProductId && embeddedProductId !== canonicalProductId) {
      throw new TikTokObservationValidationError(
        "TIKTOK_EVIDENCE_SOURCE_MISMATCH",
        `${fieldLabel} URL references product '${embeddedProductId}', which does not match observed product '${canonicalProductId}'.`
      );
    }
    return {
      normalizedRef: normalizeTikTokProductUrl(ref),
      isStructuredCapture: false,
    };
  }

  if (/^[a-z]+:\/\//i.test(ref)) {
    throw new TikTokObservationValidationError(
      "TIKTOK_EVIDENCE_INVALID",
      `${fieldLabel} uses an unsupported or insecure URI scheme.`
    );
  }

  const urnPatterns: Array<{
    prefix: string;
    allowedSources: readonly TikTokSourceType[];
    regex: RegExp;
  }> = [
    {
      prefix: "tiktok:manual-evidence:",
      allowedSources: ["MANUAL_EVIDENCE"],
      regex: /^tiktok:manual-evidence:[a-zA-Z0-9][a-zA-Z0-9._:-]{3,240}$/,
    },
    {
      prefix: "operator-capture:tiktok:",
      allowedSources: ["MANUAL_EVIDENCE"],
      regex: /^operator-capture:tiktok:[a-zA-Z0-9][a-zA-Z0-9._:-]{3,240}$/,
    },
    {
      prefix: "tiktok-api:observation:",
      allowedSources: ["OFFICIAL_TIKTOK_API"],
      regex: /^tiktok-api:observation:[a-zA-Z0-9][a-zA-Z0-9._:-]{3,240}$/,
    },
    {
      prefix: "partner-feed:tiktok:",
      allowedSources: ["AUTHORIZED_PARTNER_FEED"],
      regex: /^partner-feed:tiktok:[a-zA-Z0-9][a-zA-Z0-9._:-]{3,240}$/,
    },
    {
      prefix: "watchtower-audit:tiktok:",
      allowedSources: [
        "OFFICIAL_TIKTOK_API",
        "AUTHORIZED_PARTNER_FEED",
        "MANUAL_EVIDENCE",
      ],
      regex: /^watchtower-audit:tiktok:[a-zA-Z0-9][a-zA-Z0-9._:-]{3,240}$/,
    },
  ];

  const matchedPrefix = urnPatterns.find((entry) => ref.startsWith(entry.prefix));
  if (!matchedPrefix) {
    throw new TikTokObservationValidationError(
      "TIKTOK_EVIDENCE_INVALID",
      `${fieldLabel} must be an approved HTTPS TikTok URL or trusted evidence URN (e.g. tiktok:manual-evidence:<capture-id>).`
    );
  }

  if (!matchedPrefix.allowedSources.includes(sourceType)) {
    throw new TikTokObservationValidationError(
      "TIKTOK_EVIDENCE_SOURCE_MISMATCH",
      `Evidence prefix '${matchedPrefix.prefix}' is incompatible with sourceType '${sourceType}'.`
    );
  }

  if (ref.includes("..") || !matchedPrefix.regex.test(ref)) {
    throw new TikTokObservationValidationError(
      "TIKTOK_EVIDENCE_INVALID",
      `${fieldLabel} URN contains malformed or unsafe characters.`
    );
  }

  return { normalizedRef: ref, isStructuredCapture: true };
}

function buildDeterministicSignalKey(input: {
  explicitSignalKey?: unknown;
  canonicalProductId: string;
  sourceIdentity: string;
  observedAtIso: string;
}): string {
  if (
    input.explicitSignalKey !== undefined &&
    input.explicitSignalKey !== null &&
    input.explicitSignalKey !== ""
  ) {
    if (
      typeof input.explicitSignalKey !== "string" ||
      hasControlChars(input.explicitSignalKey)
    ) {
      throw new TikTokObservationValidationError(
        "TIKTOK_SIGNAL_KEY_INVALID",
        "Explicit signalKey must be a valid string."
      );
    }
    const key = input.explicitSignalKey.trim();
    if (
      key.length < 10 ||
      key.length > 255 ||
      key.includes("..") ||
      !/^tiktok-demand:[A-Za-z0-9._:-]{4,240}$/.test(key)
    ) {
      throw new TikTokObservationValidationError(
        "TIKTOK_SIGNAL_KEY_INVALID",
        "Explicit signalKey must begin with 'tiktok-demand:' and use bounded [A-Za-z0-9._:-] characters (max 255)."
      );
    }
    return key;
  }

  const candidate = `tiktok-demand:${input.canonicalProductId}:${input.sourceIdentity}:${input.observedAtIso}`;
  if (candidate.length <= 255) return candidate;

  const digest = createHash("sha256").update(candidate).digest("hex").slice(0, 32);
  return `tiktok-demand:${input.canonicalProductId.slice(0, 80)}:${digest}:${input.observedAtIso}`;
}

export function detectCredibleObservationConflicts(input: {
  current: {
    priceCents: number;
    currency: string;
    unitsSold: number | null;
    evidenceRef: string;
  };
  priorObservations?: CrediblePriorObservation[];
  explicitConflict?: {
    conflictingEvidenceRef?: unknown;
    conflictSummary?: unknown;
    conflictingPriceCents?: unknown;
    conflictingUnitsSold?: unknown;
  } | null;
  sourceType: TikTokSourceType;
  canonicalProductId: string;
}): string[] {
  const conflicts: string[] = [];

  if (input.explicitConflict) {
    const rawConflictRef = input.explicitConflict.conflictingEvidenceRef;
    if (rawConflictRef !== undefined && rawConflictRef !== null && rawConflictRef !== "") {
      const validated = validateTikTokEvidenceReference(
        rawConflictRef,
        input.sourceType,
        input.canonicalProductId,
        "conflictingEvidenceRef"
      );
      const summary =
        typeof input.explicitConflict.conflictSummary === "string" &&
        input.explicitConflict.conflictSummary.trim()
          ? collapseSpaces(input.explicitConflict.conflictSummary).slice(0, 240)
          : "Credible competing evidence disagrees with this observation.";
      conflicts.push(`${summary} (vs ${validated.normalizedRef})`);
    }
  }

  for (const prior of input.priorObservations ?? []) {
    if (!prior || !prior.evidenceRef) continue;
    if (
      prior.currency &&
      prior.currency.toUpperCase() !== input.current.currency.toUpperCase()
    ) {
      conflicts.push(
        `Currency conflict against ${prior.evidenceRef}: observed ${input.current.currency} vs ${prior.currency.toUpperCase()}.`
      );
    }
    if (
      typeof prior.priceCents === "number" &&
      Number.isFinite(prior.priceCents) &&
      prior.priceCents > 0
    ) {
      const diffRatio =
        Math.abs(prior.priceCents - input.current.priceCents) /
        Math.max(prior.priceCents, input.current.priceCents);
      if (diffRatio >= 0.1) {
        conflicts.push(
          `Price conflict against ${prior.evidenceRef}: ${(input.current.priceCents / 100).toFixed(2)} vs ${(prior.priceCents / 100).toFixed(2)}.`
        );
      }
    }
    if (
      typeof prior.unitsSold === "number" &&
      Number.isFinite(prior.unitsSold) &&
      input.current.unitsSold !== null
    ) {
      const maxUnits = Math.max(prior.unitsSold, input.current.unitsSold);
      if (
        (prior.unitsSold === 0 && input.current.unitsSold >= 25) ||
        (input.current.unitsSold === 0 && prior.unitsSold >= 25) ||
        (maxUnits >= 50 &&
          Math.abs(prior.unitsSold - input.current.unitsSold) / maxUnits >= 0.35)
      ) {
        conflicts.push(
          `Units-sold conflict against ${prior.evidenceRef}: ${input.current.unitsSold} vs ${prior.unitsSold}.`
        );
      }
    }
  }

  return Array.from(new Set(conflicts));
}

export type { ActionReceiptVerificationRecord, ServerVerificationAttestation };

export type NormalizeTikTokObservationOptions = {
  now?: Date;
  maxObservationAgeMs?: number;
  dataAccess?: TikTokDataAccessReport;
  engagementAuthorized?: boolean;
  priorObservations?: CrediblePriorObservation[];
  seenObservationKeys?: Set<string>;
  serverVerification?: ServerVerificationAttestation | null;
};

export function normalizeTikTokObservation(
  rawInput: unknown,
  options?: NormalizeTikTokObservationOptions
): NormalizedTikTokObservation {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    throw new TikTokObservationValidationError(
      "TIKTOK_OBSERVATION_PAYLOAD_INVALID",
      "TikTok observation input must be a JSON object."
    );
  }

  const body = rawInput as Record<string, unknown>;
  const now = options?.now ?? new Date();
  const maxObservationAgeMs =
    options?.maxObservationAgeMs ?? TIKTOK_MAX_OBSERVATION_AGE_MS;
  const dataAccess = options?.dataAccess ?? inspectTikTokDataAccess();

  const { providerIdentity, declaredProviderScope } = normalizeProvider(
    body.providerIdentity ?? body.provider ?? "tiktok"
  );

  const {
    sourceType,
    sourceIdentity,
    watchtowerSourceKind,
    sourceAuthorizationState,
  } = normalizeSource(body.sourceType, body.sourceIdentity, dataAccess);

  const { externalProductId, canonicalProductId, canonicalProductKey } =
    normalizeProductIdentity(body.productId ?? body.externalProductId);

  const productName = normalizeProductName(body.productName ?? body.title);
  const productUrl = normalizeTikTokProductUrl(body.productUrl);

  const urlProductId = extractProductIdFromTikTokUrlPath(
    new URL(productUrl).pathname
  );
  if (urlProductId && urlProductId !== canonicalProductId) {
    throw new TikTokObservationValidationError(
      "TIKTOK_PRODUCT_IDENTITY_URL_MISMATCH",
      `Product URL path references '${urlProductId}', which disagrees with productId '${canonicalProductId}'.`
    );
  }

  const productCategory = normalizeCategory(body.productCategory ?? body.category);
  const currency = normalizeCurrency(body.currency);
  const { price, priceCents } = normalizePrice(body.price, body.priceCents);

  const { observedAt, expiresAt, ageMs } = normalizeObservedTimestamp(
    body.observedAt,
    now,
    maxObservationAgeMs
  );
  const observedAtIso = observedAt.toISOString();

  const primaryEvidence = validateTikTokEvidenceReference(
    body.evidenceRef,
    sourceType,
    canonicalProductId,
    "evidenceRef"
  );

  let verificationEvidenceRef: string | null = null;
  if (
    body.verificationEvidenceRef !== undefined &&
    body.verificationEvidenceRef !== null &&
    body.verificationEvidenceRef !== ""
  ) {
    const validatedSecondary = validateTikTokEvidenceReference(
      body.verificationEvidenceRef,
      sourceType === "MANUAL_EVIDENCE" ? "MANUAL_EVIDENCE" : sourceType,
      canonicalProductId,
      "verificationEvidenceRef"
    );
    if (validatedSecondary.normalizedRef === primaryEvidence.normalizedRef) {
      throw new TikTokObservationValidationError(
        "TIKTOK_VERIFICATION_EVIDENCE_DUPLICATE",
        "verificationEvidenceRef must be an independent corroborating reference, not a copy of evidenceRef."
      );
    }
    verificationEvidenceRef = validatedSecondary.normalizedRef;
  }

  const operatorCaptureNote =
    typeof body.operatorCaptureNote === "string" &&
    !hasControlChars(body.operatorCaptureNote) &&
    body.operatorCaptureNote.trim()
      ? collapseSpaces(body.operatorCaptureNote).slice(0, 500)
      : null;

  const requestedTruthState =
    body.truthState === undefined || body.truthState === null || body.truthState === ""
      ? null
      : String(body.truthState).trim().toUpperCase();

  if (
    requestedTruthState !== null &&
    requestedTruthState !== "OBSERVED" &&
    requestedTruthState !== "VERIFIED" &&
    requestedTruthState !== "CONFLICT"
  ) {
    throw new TikTokObservationValidationError(
      "TIKTOK_TRUTH_STATE_INVALID",
      `Unsupported truthState '${requestedTruthState}'.`
    );
  }

  // NEVER trust a client-supplied boolean (such as independentVerificationConfirmed).
  // VERIFIED truth state requires a server-resolved verification attestation from a
  // persisted admin action_receipts record matching verificationEvidenceRef.
  // Note: this records an authorized administrator's attestation, not live TikTok API validation.
  const serverAttestation = options?.serverVerification;
  const serverAttestationTimeMs = serverAttestation?.verifiedAt
    ? new Date(serverAttestation.verifiedAt).getTime()
    : Number.NaN;
  const satisfiesIndependentVerification = Boolean(
    verificationEvidenceRef &&
      serverAttestation &&
      isTrustedServerVerificationAttestation(serverAttestation) &&
      serverAttestation.verified === true &&
      serverAttestation.verificationEvidenceRef === verificationEvidenceRef &&
      typeof serverAttestation.verifiedBy === "string" &&
      serverAttestation.verifiedBy.trim().length > 0 &&
      Number.isFinite(serverAttestationTimeMs) &&
      serverAttestationTimeMs <= now.getTime()
  );

  if (requestedTruthState === "VERIFIED" && !satisfiesIndependentVerification) {
    throw new TikTokObservationValidationError(
      "TIKTOK_VERIFICATION_EVIDENCE_REQUIRED",
      "VERIFIED truth state requires a server-validated verification record; client-supplied confirmation flags are not accepted."
    );
  }

  // Raw metric containers validation
  const rawDemandObj =
    body.demandMetrics === undefined || body.demandMetrics === null
      ? {}
      : body.demandMetrics;
  const rawEngagementObj =
    body.engagementMetrics === undefined || body.engagementMetrics === null
      ? {}
      : body.engagementMetrics;

  if (typeof rawDemandObj !== "object" || Array.isArray(rawDemandObj)) {
    throw new TikTokObservationValidationError(
      "TIKTOK_METRIC_VALUE_INVALID",
      "demandMetrics must be a JSON object when provided."
    );
  }
  if (typeof rawEngagementObj !== "object" || Array.isArray(rawEngagementObj)) {
    throw new TikTokObservationValidationError(
      "TIKTOK_METRIC_VALUE_INVALID",
      "engagementMetrics must be a JSON object when provided."
    );
  }

  for (const key of Object.keys(rawDemandObj as Record<string, unknown>)) {
    if (!DEMAND_METRIC_KEYS.includes(key as DemandMetricKey)) {
      throw new TikTokObservationValidationError(
        "TIKTOK_METRIC_KEY_UNSUPPORTED",
        `Unsupported demand metric key '${key.slice(0, 40)}'.`
      );
    }
  }
  for (const key of Object.keys(rawEngagementObj as Record<string, unknown>)) {
    if (!ENGAGEMENT_METRIC_KEYS.includes(key as EngagementMetricKey)) {
      throw new TikTokObservationValidationError(
        "TIKTOK_METRIC_KEY_UNSUPPORTED",
        `Unsupported engagement metric key '${key.slice(0, 40)}'.`
      );
    }
  }

  const engagementAuthorized =
    options?.engagementAuthorized ?? body.engagementAuthorized !== false;

  if (!engagementAuthorized) {
    for (const key of ENGAGEMENT_METRIC_KEYS) {
      const val = (rawEngagementObj as Record<string, unknown>)[key];
      if (
        val !== undefined &&
        val !== null &&
        val !== "" &&
        String(val).toUpperCase() !== "UNAVAILABLE" &&
        !(
          typeof val === "object" &&
          !Array.isArray(val) &&
          String((val as Record<string, unknown>).state || "").toUpperCase() ===
            "UNAVAILABLE"
        )
      ) {
        throw new TikTokObservationValidationError(
          "TIKTOK_ENGAGEMENT_METRICS_NOT_AUTHORIZED",
          `Engagement metric '${key}' cannot be submitted when engagement metrics are not authorized for this source.`
        );
      }
    }
  }

  const demandMetrics = Object.fromEntries(
    DEMAND_METRIC_KEYS.map((key) => [
      key,
      normalizeSingleMetric(
        (rawDemandObj as Record<string, unknown>)[key],
        key,
        satisfiesIndependentVerification
      ),
    ])
  ) as Record<DemandMetricKey, NormalizedTikTokMetric>;

  const engagementMetrics = Object.fromEntries(
    ENGAGEMENT_METRIC_KEYS.map((key) => {
      const rawVal = (rawEngagementObj as Record<string, unknown>)[key];
      if (!engagementAuthorized && (rawVal === undefined || rawVal === null || rawVal === "")) {
        return [
          key,
          {
            state: "UNAVAILABLE" as const,
            value: null,
            verified: false,
            verificationState: "NOT_APPLICABLE" as const,
          },
        ];
      }
      return [
        key,
        normalizeSingleMetric(rawVal, key, satisfiesIndependentVerification),
      ];
    })
  ) as Record<EngagementMetricKey, NormalizedTikTokMetric>;

  const allMetricsEntries: Array<[string, NormalizedTikTokMetric]> = [
    ...Object.entries(demandMetrics),
    ...Object.entries(engagementMetrics),
  ];

  const reportedPositiveKeys = allMetricsEntries
    .filter(([, m]) => m.state === "REPORTED_POSITIVE")
    .map(([k]) => k);
  const reportedZeroKeys = allMetricsEntries
    .filter(([, m]) => m.state === "REPORTED_ZERO")
    .map(([k]) => k);
  const missingKeys = allMetricsEntries
    .filter(([, m]) => m.state === "MISSING")
    .map(([k]) => k);
  const unavailableKeys = allMetricsEntries
    .filter(([, m]) => m.state === "UNAVAILABLE")
    .map(([k]) => k);
  const unverifiedKeys = allMetricsEntries
    .filter(([, m]) => m.state === "UNVERIFIED")
    .map(([k]) => k);

  const reportedCount = reportedPositiveKeys.length + reportedZeroKeys.length;
  const totalCount = allMetricsEntries.length;
  const completenessPct = Math.round((reportedCount / totalCount) * 100);

  let economics: NormalizedTikTokEconomics;
  try {
    const rawEcon =
      body.economics && typeof body.economics === "object" && !Array.isArray(body.economics)
        ? (body.economics as TikTokEconomicsInput)
        : null;
    if (
      body.economics !== undefined &&
      body.economics !== null &&
      rawEcon === null
    ) {
      throw new TikTokObservationValidationError(
        "TIKTOK_ECONOMICS_VALUE_INVALID",
        "economics must be a JSON object when provided."
      );
    }
    economics = evaluateTikTokObservationEconomics({
      salePriceCents: priceCents,
      currency,
      raw: rawEcon,
    });
  } catch (err) {
    if (err instanceof TikTokObservationValidationError) throw err;
    if (err instanceof TikTokEconomicsValidationError) {
      throw new TikTokObservationValidationError(err.code, err.message);
    }
    throw err;
  }

  const explicitConflict =
    body.conflict && typeof body.conflict === "object" && !Array.isArray(body.conflict)
      ? (body.conflict as {
          conflictingEvidenceRef?: unknown;
          conflictSummary?: unknown;
          conflictingPriceCents?: unknown;
          conflictingUnitsSold?: unknown;
        })
      : null;

  const conflictReasons = detectCredibleObservationConflicts({
    current: {
      priceCents,
      currency,
      unitsSold:
        demandMetrics.unitsSold.state === "REPORTED_POSITIVE" ||
        demandMetrics.unitsSold.state === "REPORTED_ZERO"
          ? demandMetrics.unitsSold.value
          : null,
      evidenceRef: primaryEvidence.normalizedRef,
    },
    priorObservations: options?.priorObservations,
    explicitConflict,
    sourceType,
    canonicalProductId,
  });

  if (requestedTruthState === "CONFLICT" && conflictReasons.length === 0) {
    throw new TikTokObservationValidationError(
      "TIKTOK_CONFLICT_EVIDENCE_REQUIRED",
      "CONFLICT truth state requires credible conflicting evidence."
    );
  }

  const truthState: "OBSERVED" | "VERIFIED" | "CONFLICT" =
    conflictReasons.length > 0
      ? "CONFLICT"
      : satisfiesIndependentVerification
        ? "VERIFIED"
        : "OBSERVED";

  const evidenceQuality: TikTokEvidenceQuality =
    satisfiesIndependentVerification
      ? "STRONG_INDEPENDENT_VERIFICATION"
      : sourceAuthorizationState === "LIVE_AUTHORIZED_SOURCE"
        ? "AUTHORIZED_SINGLE_SOURCE"
        : primaryEvidence.isStructuredCapture ||
            (Boolean(operatorCaptureNote) && reportedCount >= 2)
          ? "OPERATOR_MANUAL_CAPTURE"
          : "WEAK_MANUAL_EVIDENCE";

  const signalKey = buildDeterministicSignalKey({
    explicitSignalKey: body.signalKey,
    canonicalProductId,
    sourceIdentity,
    observedAtIso,
  });

  if (options?.seenObservationKeys) {
    if (options.seenObservationKeys.has(signalKey)) {
      throw new TikTokObservationValidationError(
        "TIKTOK_DUPLICATE_OBSERVATION",
        `Duplicate TikTok observation '${signalKey}' in batch.`
      );
    }
    options.seenObservationKeys.add(signalKey);
  }

  const riskFlags: string[] = [];
  if (currency !== "USD") {
    riskFlags.push("NON_USD_CURRENCY");
  }
  if (
    PROHIBITED_MERCHANDISE_PATTERN.test(productName) ||
    (productCategory && PROHIBITED_MERCHANDISE_PATTERN.test(productCategory))
  ) {
    riskFlags.push("RESTRICTED_CATEGORY_RISK");
  }
  if (sourceAuthorizationState === "MANUAL_EVIDENCE") {
    riskFlags.push("MANUAL_SOURCE_REQUIRES_CORROBORATION");
  }
  if (unverifiedKeys.length > 0) {
    riskFlags.push("UNVERIFIED_METRICS_PRESENT");
  }
  if (truthState === "CONFLICT") {
    riskFlags.push("CREDIBLE_EVIDENCE_CONFLICT");
  }

  const freshness = classifyTikTokFreshness(
    observedAtIso,
    now,
    maxObservationAgeMs
  );

  return {
    schemaVersion: "ACRE_ERA_TIKTOK_OBSERVATION_R0",
    signalKey,
    providerIdentity,
    declaredProviderScope,
    sourceType,
    sourceIdentity,
    watchtowerSourceKind,
    sourceAuthorizationState,
    externalProductId,
    canonicalProductId,
    canonicalProductKey,
    productName,
    productUrl,
    productCategory,
    price,
    priceCents,
    currency,
    demandMetrics,
    engagementMetrics,
    metricAvailability: {
      reportedPositiveKeys,
      reportedZeroKeys,
      missingKeys,
      unavailableKeys,
      unverifiedKeys,
      reportedCount,
      totalCount,
      completenessPct,
    },
    observedAt: observedAtIso,
    expiresAt: expiresAt.toISOString(),
    ageMs,
    maxObservationAgeMs,
    freshnessState: freshness.state,
    evidenceRef: primaryEvidence.normalizedRef,
    verificationEvidenceRef,
    operatorCaptureNote,
    evidenceQuality,
    truthState,
    conflictReasons,
    economics,
    riskFlags,
    imageDisplayAuthorized: false,
    commercialAuthority: {
      affiliatePromotionAuthorized: false,
      productImportAuthorized: false,
      productPublicationAuthorized: false,
      storefrontPlacementAuthorized: false,
      customerNotificationAuthorized: false,
      purchaseAuthorized: false,
      advertisingSpendAuthorized: false,
    },
  };
}

export function normalizeTikTokObservationBatch(
  rawItems: unknown,
  options?: Omit<NormalizeTikTokObservationOptions, "seenObservationKeys">
): {
  accepted: NormalizedTikTokObservation[];
  rejected: Array<{ index: number; code: string; error: string }>;
} {
  if (!Array.isArray(rawItems)) {
    throw new TikTokObservationValidationError(
      "TIKTOK_BATCH_INVALID",
      "Batch observations input must be an array."
    );
  }
  if (rawItems.length === 0 || rawItems.length > 50) {
    throw new TikTokObservationValidationError(
      "TIKTOK_BATCH_SIZE_INVALID",
      "Batch observations must contain between 1 and 50 items."
    );
  }

  const seenObservationKeys = new Set<string>();
  const accepted: NormalizedTikTokObservation[] = [];
  const rejected: Array<{ index: number; code: string; error: string }> = [];

  rawItems.forEach((item, index) => {
    try {
      accepted.push(
        normalizeTikTokObservation(item, {
          ...options,
          seenObservationKeys,
        })
      );
    } catch (err) {
      const code =
        err instanceof TikTokObservationValidationError
          ? err.code
          : "TIKTOK_OBSERVATION_INVALID";
      const error = err instanceof Error ? err.message : "Invalid observation.";
      rejected.push({ index, code, error });
    }
  });

  return { accepted, rejected };
}

function formatAvailableMetricsSummary(
  obs: NormalizedTikTokObservation
): string {
  const entries: string[] = [];
  for (const [key, metric] of [
    ...Object.entries(obs.demandMetrics),
    ...Object.entries(obs.engagementMetrics),
  ]) {
    if (metric.state === "REPORTED_POSITIVE" || metric.state === "REPORTED_ZERO") {
      entries.push(`${key}=${metric.value}`);
    } else if (metric.state === "UNVERIFIED") {
      entries.push(
        metric.value !== null ? `${key}=${metric.value}(unverified)` : `${key}=unverified`
      );
    }
  }
  return entries.length > 0 ? entries.join(", ").slice(0, 500) : "none reported";
}

function formatMissingMetricsSummary(
  obs: NormalizedTikTokObservation
): string {
  const parts: string[] = [];
  for (const key of obs.metricAvailability.missingKeys) {
    parts.push(`${key}:missing`);
  }
  for (const key of obs.metricAvailability.unavailableKeys) {
    parts.push(`${key}:unavailable`);
  }
  return parts.length > 0 ? parts.join(", ").slice(0, 500) : "none";
}

export function buildTikTokWatchtowerSignalInput(
  observation: NormalizedTikTokObservation,
  scoring: TikTokObservationScore
): WatchtowerSignalInput {
  const publicPayload: Record<string, unknown> = {
    providerSlug: observation.providerIdentity,
    externalProductId: observation.externalProductId,
    productName: observation.productName,
    productUrl: observation.productUrl,
    currency: observation.currency,
    currentPriceCents: observation.priceCents,
    observedAt: observation.observedAt,
    authorizationState: "OBSERVATION_ONLY_UNAPPROVED",
    sourceStatus: observation.sourceAuthorizationState,
    economicsState: observation.economics.economicsState,
    observationScore: scoring.overallScore,
    confidenceScore: scoring.confidenceScore,
    completenessPct: scoring.completenessPct,
    availableMetricsSummary: formatAvailableMetricsSummary(observation),
    missingMetricsSummary: formatMissingMetricsSummary(observation),
    holdReasonsSummary: scoring.holdReasons.join(" | ").slice(0, 1000),
    publicNote: scoring.explanation.slice(0, 3000),
  };

  if (observation.productCategory) {
    publicPayload.productCategory = observation.productCategory;
  }

  if (
    observation.demandMetrics.unitsSold.state === "REPORTED_POSITIVE" ||
    observation.demandMetrics.unitsSold.state === "REPORTED_ZERO"
  ) {
    publicPayload.demandCount = observation.demandMetrics.unitsSold.value as number;
  }

  // Private payload uses bounded analytical keys only; zero secrets, zero PII,
  // and zero substrings matching PRIVATE_DENY_FRAGMENTS in signal-policy.ts.
  const privatePayload: Record<string, unknown> = {
    schemaVersion: observation.schemaVersion,
    providerIdentity: observation.providerIdentity,
    declaredProviderScope: observation.declaredProviderScope,
    sourceType: observation.sourceType,
    sourceIdentity: observation.sourceIdentity,
    sourceAuthorizationState: observation.sourceAuthorizationState,
    evidenceQuality: observation.evidenceQuality,
    verificationEvidenceRef: observation.verificationEvidenceRef,
    operatorCaptureNote: observation.operatorCaptureNote,
    freshness: {
      state: scoring.freshnessState,
      ageHours: scoring.ageHours,
      maxObservationAgeMs: observation.maxObservationAgeMs,
    },
    demandMetrics: observation.demandMetrics,
    engagementMetrics: observation.engagementMetrics,
    metricAvailability: observation.metricAvailability,
    economics: observation.economics,
    scoringBreakdown: {
      overallScore: scoring.overallScore,
      confidenceScore: scoring.confidenceScore,
      completenessPct: scoring.completenessPct,
      dimensions: scoring.dimensions,
      positiveFactors: scoring.positiveFactors,
      negativeFactors: scoring.negativeFactors,
      missingInformation: scoring.missingInformation,
      holdStatus: scoring.holdStatus,
      observationEligibleForQualificationReview:
        scoring.observationEligibleForQualificationReview,
      commercialAuthorizationGate: scoring.commercialAuthorizationGate,
    },
    holdReasons: scoring.holdReasons,
    riskFlags: scoring.riskFlags,
    conflictReasons: observation.conflictReasons,
    commercialAuthority: observation.commercialAuthority,
  };

  return {
    signalKey: observation.signalKey,
    signalType: "DEMAND_OBSERVATION",
    subjectType: "PRODUCT",
    subjectKey: observation.canonicalProductKey,
    truthState: observation.truthState,
    sourceKind: observation.watchtowerSourceKind,
    evidenceRef: observation.evidenceRef,
    observedAt: observation.observedAt,
    expiresAt: observation.expiresAt,
    publicPayload,
    privatePayload,
  };
}
