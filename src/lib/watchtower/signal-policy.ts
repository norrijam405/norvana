import { sha256CanonicalDigest } from "../evidence/canonical-json.ts";

export const WATCHTOWER_SIGNAL_TYPES = [
  "PRICE_OBSERVATION",
  "STOCK_OBSERVATION",
  "ROUTE_BEST_CHANGED",
  "ROUTE_STATE_CHANGED",
  "ERA_STATE_CHANGED",
  "REQUEST_STATE_CHANGED",
  "QUALIFICATION_STATE_CHANGED",
  "PARTNER_STATE_CHANGED",
  "BRAND_STATE_CHANGED",
  "LOCAL_SEASONAL_AVAILABILITY",
  "AUTHORIZATION_OBSERVATION",
  "PROVENANCE_OBSERVATION",
  "RECALL_SAFETY_OBSERVATION",
  "SHIPPING_OBSERVATION",
  "WARRANTY_OBSERVATION",
  "RETURN_POLICY_OBSERVATION",
  "DEMAND_OBSERVATION",
  "CUSTOMER_VOICE_OBSERVATION",
] as const;

export const WATCHTOWER_SIGNAL_SUBJECT_TYPES = [
  "PRODUCT",
  "ROUTE",
  "BRAND",
  "ERA",
  "REQUEST",
  "PROVIDER",
  "CATEGORY",
  "LOCAL_PARTNER",
] as const;

export const WATCHTOWER_TRUTH_STATES = [
  "OBSERVED",
  "VERIFIED",
  "CONFLICT",
] as const;

export const WATCHTOWER_SIGNAL_SOURCE_KINDS = [
  "OFFICIAL_API",
  "OFFICIAL_WEB",
  "PARTNER_FEED",
  "SUPPLIER_API",
  "CUSTOMER_VOICE",
  "INTERNAL",
  "MANUAL_EVIDENCE",
  "GOVERNMENT",
] as const;

const PUBLIC_KEYS = new Set([
  "productSlug",
  "providerSlug",
  "externalProductId",
  "productName",
  "productUrl",
  "productCategory",
  "brand",
  "routeId",
  "sellerName",
  "currency",
  "currentPriceCents",
  "previousPriceCents",
  "stockState",
  "previousStockState",
  "eraSlug",
  "currentState",
  "previousState",
  "requestId",
  "publicNote",
  "observedAt",
  "deliveryMinDays",
  "deliveryMaxDays",
  "warrantySummary",
  "returnSummary",
  "authorizationState",
  "sourceStatus",
  "economicsState",
  "provenanceState",
  "recallStatus",
  "demandCount",
  "observationScore",
  "confidenceScore",
  "completenessPct",
  "availableMetricsSummary",
  "missingMetricsSummary",
  "holdReasonsSummary",
  "rating",
  "reviewCount",
  "season",
  "availabilityState",
]);

const NUMERIC_PUBLIC_KEYS = new Set([
  "routeId",
  "requestId",
  "currentPriceCents",
  "previousPriceCents",
  "deliveryMinDays",
  "deliveryMaxDays",
  "demandCount",
  "observationScore",
  "confidenceScore",
  "completenessPct",
  "rating",
  "reviewCount",
]);

const PERCENT_PUBLIC_KEYS = new Set([
  "observationScore",
  "confidenceScore",
  "completenessPct",
]);

const LONG_STRING_PUBLIC_KEYS = new Set([
  "publicNote",
  "warrantySummary",
  "returnSummary",
]);

const PRIVATE_DENY_FRAGMENTS = [
  "password",
  "secret",
  "token",
  "apikey",
  "api_key",
  "accesskey",
  "access_key",
  "cookie",
  "session",
  "customeremail",
  "customer_email",
  "email",
  "phone",
  "address",
  "card",
  "paymentintent",
  "payment_intent",
  "actorkeyhash",
  "actor_key_hash",
  "credential",
  "bearer",
  "authorizationheader",
  "authorization_header",
  "customerid",
  "customer_id",
  "userid",
  "user_id",
  "ipaddress",
  "ip_address",
  "ssn",
  "socialsecurity",
  "social_security",
  "taxid",
  "tax_id",
  "dateofbirth",
  "date_of_birth",
];

const UNSAFE_PUBLIC_URL_PARAM_FRAGMENTS = [
  ...PRIVATE_DENY_FRAGMENTS,
  "passwd",
  "private",
  "auth",
  "sig",
  "signature",
  "mstoken",
  "ttwid",
  "xbogus",
  "verifyfp",
  "webid",
  "deviceid",
  "device_id",
  "jwt",
  "oauth",
];

const TIKTOK_ALLOWED_PUBLIC_HOSTS = new Set([
  "tiktok.com",
  "www.tiktok.com",
  "shop.tiktok.com",
  "m.tiktok.com",
  "seller-us.tiktok.com",
  "affiliate.tiktok.com",
]);

function hasUnsafeUrlQueryParam(parsedUrl: URL): boolean {
  for (const [key, val] of parsedUrl.searchParams.entries()) {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9_]/g, "");
    if (
      UNSAFE_PUBLIC_URL_PARAM_FRAGMENTS.some((fragment) =>
        normalizedKey.includes(fragment)
      )
    ) {
      return true;
    }
    const trimmedVal = val.trim();
    if (
      /^Bearer\s+/i.test(trimmedVal) ||
      /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(trimmedVal)
    ) {
      return true;
    }
  }
  return false;
}
function clean(value: unknown, max: number) {
  return String(value || "").trim().slice(0, max);
}

function jsonObject(value: unknown, code: string, maxBytes: number) {
  if (!value) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new Error(code);
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new Error(code);
  }
  if (serialized.length > maxBytes) throw new Error(code + "_TOO_LARGE");
  return value as Record<string, unknown>;
}

function containsDeniedPrivateKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsDeniedPrivateKey);
  if (!value || typeof value !== "object") return false;

  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const normalized = key.toLowerCase().replace(/[^a-z0-9_]/g, "");
    if (PRIVATE_DENY_FRAGMENTS.some((fragment) => normalized.includes(fragment))) {
      return true;
    }
    if (containsDeniedPrivateKey(nested)) return true;
  }
  return false;
}

function normalizePublicValue(key: string, value: unknown) {
  if (NUMERIC_PUBLIC_KEYS.has(key)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_INVALID");
    }
    if (
      key !== "rating" &&
      !Number.isInteger(value)
    ) {
      throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_INVALID");
    }
    if (key === "rating" && value > 5) {
      throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_INVALID");
    }
    if (PERCENT_PUBLIC_KEYS.has(key) && value > 100) {
      throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_INVALID");
    }
    return value;
  }

  if (typeof value !== "string") {
    throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_INVALID");
  }

  if (key === "productUrl") {
    if (!value || value.length > 1500 || /[\u0000-\u001F\u007F]/.test(value)) {
      throw new Error(
        value.length > 1500
          ? "WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_TOO_LARGE"
          : "WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_INVALID"
      );
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(value);
    } catch {
      throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_INVALID");
    }
    if (
      parsedUrl.protocol !== "https:" ||
      parsedUrl.username ||
      parsedUrl.password ||
      parsedUrl.port ||
      parsedUrl.hash ||
      hasUnsafeUrlQueryParam(parsedUrl)
    ) {
      throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_INVALID");
    }
    return value;
  }

  if (key === "providerSlug") {
    if (value.length > 120) {
      throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_TOO_LARGE");
    }
    if (!/^[a-z0-9][a-z0-9._-]{0,119}$/.test(value)) {
      throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_INVALID");
    }
    return value;
  }

  if (key === "externalProductId") {
    if (value.length > 120) {
      throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_TOO_LARGE");
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(value)) {
      throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_INVALID");
    }
    return value;
  }

  if (key === "sourceStatus" || key === "economicsState") {
    if (value.length > 60) {
      throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_TOO_LARGE");
    }
    if (!/^[A-Z][A-Z0-9_]{1,59}$/.test(value)) {
      throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_INVALID");
    }
    return value;
  }

  if (
    key === "productName" ||
    key === "productCategory" ||
    key === "availableMetricsSummary" ||
    key === "missingMetricsSummary" ||
    key === "holdReasonsSummary"
  ) {
    const fieldMax =
      key === "productName"
        ? 255
        : key === "productCategory"
          ? 120
          : key === "holdReasonsSummary"
            ? 1000
            : 500;
    if (value.length > fieldMax) {
      throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_TOO_LARGE");
    }
    if (!value.trim() || /[\u0000-\u001F\u007F]/.test(value)) {
      throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_INVALID");
    }
    return value;
  }

  const max = LONG_STRING_PUBLIC_KEYS.has(key) ? 3000 : 500;
  if (value.length > max) {
    throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_TOO_LARGE");
  }
  return value;
}

export type WatchtowerSignalInput = {
  signalKey: unknown;
  signalType: unknown;
  subjectType: unknown;
  subjectKey: unknown;
  truthState?: unknown;
  sourceKind: unknown;
  evidenceRef: unknown;
  observedAt: unknown;
  expiresAt?: unknown;
  publicPayload?: unknown;
  privatePayload?: unknown;
};

export function parseWatchtowerSignal(
  input: WatchtowerSignalInput,
  now = new Date()
) {
  const signalKey = clean(input.signalKey, 255);
  const signalType = clean(input.signalType, 80).toUpperCase();
  const subjectType = clean(input.subjectType, 40).toUpperCase();
  const subjectKey = clean(input.subjectKey, 255);
  const truthState = clean(input.truthState || "OBSERVED", 30).toUpperCase();
  const sourceKind = clean(input.sourceKind, 60).toUpperCase();
  const evidenceRef = clean(input.evidenceRef, 1500);
  const observedAt = new Date(String(input.observedAt || ""));
  const expiresAt =
    input.expiresAt === undefined || input.expiresAt === null || input.expiresAt === ""
      ? null
      : new Date(String(input.expiresAt));

  if (!signalKey) throw new Error("WATCHTOWER_SIGNAL_KEY_REQUIRED");
  if (
    !WATCHTOWER_SIGNAL_TYPES.includes(
      signalType as (typeof WATCHTOWER_SIGNAL_TYPES)[number]
    )
  ) {
    throw new Error("WATCHTOWER_SIGNAL_TYPE_INVALID");
  }
  if (
    !WATCHTOWER_SIGNAL_SUBJECT_TYPES.includes(
      subjectType as (typeof WATCHTOWER_SIGNAL_SUBJECT_TYPES)[number]
    )
  ) {
    throw new Error("WATCHTOWER_SIGNAL_SUBJECT_INVALID");
  }
  if (!subjectKey) throw new Error("WATCHTOWER_SIGNAL_SUBJECT_KEY_REQUIRED");
  if (
    !WATCHTOWER_TRUTH_STATES.includes(
      truthState as (typeof WATCHTOWER_TRUTH_STATES)[number]
    )
  ) {
    throw new Error("WATCHTOWER_SIGNAL_TRUTH_STATE_INVALID");
  }
  if (
    !WATCHTOWER_SIGNAL_SOURCE_KINDS.includes(
      sourceKind as (typeof WATCHTOWER_SIGNAL_SOURCE_KINDS)[number]
    )
  ) {
    throw new Error("WATCHTOWER_SIGNAL_SOURCE_KIND_INVALID");
  }
  if (!evidenceRef) throw new Error("WATCHTOWER_SIGNAL_EVIDENCE_REQUIRED");
  if (!Number.isFinite(observedAt.getTime())) {
    throw new Error("WATCHTOWER_SIGNAL_OBSERVED_AT_INVALID");
  }
  if (observedAt.getTime() > now.getTime() + 5 * 60 * 1000) {
    throw new Error("WATCHTOWER_SIGNAL_OBSERVED_AT_FUTURE");
  }
  if (expiresAt && !Number.isFinite(expiresAt.getTime())) {
    throw new Error("WATCHTOWER_SIGNAL_EXPIRES_AT_INVALID");
  }
  if (expiresAt && expiresAt <= observedAt) {
    throw new Error("WATCHTOWER_SIGNAL_EXPIRY_INVALID");
  }

  const rawPublic = jsonObject(
    input.publicPayload,
    "WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_INVALID",
    12_000
  );
  const publicEntries = Object.entries(rawPublic);
  if (publicEntries.some(([key]) => !PUBLIC_KEYS.has(key))) {
    throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_KEY_NOT_ALLOWED");
  }

  const publicPayload = Object.fromEntries(
    publicEntries.map(([key, value]) => [
      key,
      normalizePublicValue(key, value),
    ])
  );

  if (
    typeof publicPayload.productUrl === "string" &&
    (subjectKey.toLowerCase().startsWith("tiktok:") ||
      publicPayload.providerSlug === "tiktok")
  ) {
    const host = new URL(publicPayload.productUrl).hostname.toLowerCase();
    if (!TIKTOK_ALLOWED_PUBLIC_HOSTS.has(host)) {
      throw new Error("WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_INVALID");
    }
  }

  const privatePayload = jsonObject(
    input.privatePayload,
    "WATCHTOWER_SIGNAL_PRIVATE_PAYLOAD_INVALID",
    40_000
  );

  if (containsDeniedPrivateKey(privatePayload)) {
    throw new Error("WATCHTOWER_SIGNAL_PRIVATE_PAYLOAD_SENSITIVE_KEY");
  }

  const normalized = {
    signalKey,
    signalType,
    subjectType,
    subjectKey,
    truthState,
    sourceKind,
    evidenceRef,
    observedAt,
    expiresAt,
    publicPayload,
    privatePayload,
  };

  return {
    ...normalized,
    payloadDigest: sha256CanonicalDigest({
      ...normalized,
      observedAt: observedAt.toISOString(),
      expiresAt: expiresAt?.toISOString() ?? null,
    }),
  };
}

export function signalIsFresh(
  signal: { expiresAt: Date | string | null },
  now = new Date()
) {
  if (!signal.expiresAt) return true;
  const expiresAt = new Date(signal.expiresAt);
  return Number.isFinite(expiresAt.getTime()) && now < expiresAt;
}
