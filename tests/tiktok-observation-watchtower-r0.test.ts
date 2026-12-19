import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { NextRequest } from "next/server";

process.env.DATABASE_URL ||=
  "postgresql://norvana_test:norvana_test@127.0.0.1:1/norvana_offline_test";

const mutableProcessEnv = process.env as Record<string, string | undefined>;

// This test file explicitly opts into the isolated in-memory test store.
// Never override production mode; production-context tests must fail closed.
if (process.env.NODE_ENV !== "production") {
  mutableProcessEnv.NODE_ENV = "test";
  process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS = "1";
}

import * as tiktokAdapterModule from "../src/lib/commerce/tiktok-observation-adapter.ts";
import {
  buildTikTokWatchtowerSignalInput,
  inspectTikTokDataAccess,
  normalizeTikTokObservation,
  normalizeTikTokObservationBatch,
  normalizeTikTokProductUrl,
  scoreTikTokObservation,
  TikTokObservationValidationError,
  type ActionReceiptVerificationRecord,
} from "../src/lib/commerce/tiktok-observation-adapter.ts";
import { authenticateCurrentRecoveryAdmin } from "../src/lib/admin-guard.ts";
import { ingestWatchtowerSignal } from "../src/lib/watchtower/signal-bus.ts";
import { resolveAttestationFromReceiptRowsForTests } from "../src/lib/watchtower/tiktok-receipt-verifier.ts";
import { createAppendOnlyMemoryWatchtowerStore } from "./helpers/memory-watchtower-store.ts";
import { parseWatchtowerSignal } from "../src/lib/watchtower/signal-policy.ts";
import { projectWatchtowerSignalToCustomerAlert } from "../src/lib/watchtower/signal-projector.ts";
import { SEEDED_SCOUT_PICKS } from "../src/lib/watchtower/seeded-scout-picks.ts";

const {
  createTikTokScoutRouteHandlers,
  createTikTokVerificationRouteHandlers,
} = await import("../src/lib/watchtower/tiktok-scout-service.ts");
import type { TikTokVerificationReceiptStore } from "../src/lib/watchtower/tiktok-scout-service.ts";
const { POST: defaultPostHandler } = await import(
  "../src/app/api/admin/tiktok/scout/route.ts"
);

const FIXED_NOW = new Date("2026-12-14T18:00:00.000Z");

function trustedTestAttestation(
  canonicalProductKey: string,
  verificationEvidenceRef: string
) {
  return resolveAttestationFromReceiptRowsForTests(
    [
      {
        id: 9001,
        actionType: "TIKTOK_OBSERVATION_VERIFICATION",
        subjectType: "PRODUCT",
        subjectId: canonicalProductKey,
        status: "VERIFIED",
        actor: "recovery-admin-token",
        details: {
          canonicalProductKey,
          verificationEvidenceRef,
          serverValidated: true,
          revoked: false,
        },
        createdAt: FIXED_NOW,
      },
    ],
    {
      canonicalProductKey,
      verificationEvidenceRef,
    }
  );
}

function validManualObservationInput(overrides: Record<string, unknown> = {}) {
  return {
    providerIdentity: "tiktok",
    sourceType: "MANUAL_EVIDENCE",
    sourceIdentity: "operator:tiktok-manual-desk",
    productId: "1729403920192837465",
    productName: "Stainless Steel Magnetic Spice Rack Organizer",
    productUrl:
      "https://shop.tiktok.com/view/product/1729403920192837465?utm_source=copy&b=2&a=1#section",
    productCategory: "Kitchen & Storage",
    price: "28.50",
    currency: "USD",
    observedAt: "2026-12-14T16:30:00.000Z",
    evidenceRef: "tiktok:manual-evidence:capture-20261214-spice-01",
    operatorCaptureNote:
      "Operator captured product page demand counters; no affiliate programme or supplier terms attached.",
    demandMetrics: {
      unitsSold: 420,
      orderVelocityPerDay: 18.5,
      activeCreatorCount: 0,
      trendIndex: 74,
    },
    engagementMetrics: {
      viewCount: 85_000,
      likeCount: 4_200,
      shareCount: { state: "UNAVAILABLE" },
      saveCount: { state: "UNVERIFIED", value: 690 },
    },
    ...overrides,
  };
}

function authorizedLiveApiDataAccess() {
  return inspectTikTokDataAccess(
    { TIKTOK_OFFICIAL_API_TOKEN: "present" },
    { officialApiAuthorized: true, officialApiVerified: true }
  );
}

// ============================================================================
// 1. Adapter and Source Authorization
// ============================================================================

test("data access inspector reports NOT_CONNECTED/UNAVAILABLE by default and never fakes live access from env vars alone", () => {
  const unconfigured = inspectTikTokDataAccess({});
  assert.equal(unconfigured.overallState, "NOT_CONNECTED");
  assert.equal(unconfigured.liveApiState, "NOT_CONNECTED");
  assert.equal(unconfigured.partnerFeedState, "UNAVAILABLE");
  assert.equal(unconfigured.tiktokShopState, "NOT_CONNECTED");
  assert.equal(unconfigured.manualWorkflowState, "MANUAL_EVIDENCE");
  assert.equal(unconfigured.activeSourceMode, "MANUAL_EVIDENCE");
  assert.equal(unconfigured.liveRetrievalAvailable, false);
  assert.equal(unconfigured.tiktokShopConnected, false);

  // Env variable presence without verified runtime connector attestation MUST NOT claim LIVE_AUTHORIZED_SOURCE
  const unverifiedEnv = inspectTikTokDataAccess({
    TIKTOK_OFFICIAL_API_TOKEN: "unverified-env-placeholder",
    TIKTOK_PARTNER_FEED_TOKEN: "unverified-feed-placeholder",
  });
  assert.equal(unverifiedEnv.overallState, "NOT_VERIFIED");
  assert.equal(unverifiedEnv.liveApiState, "NOT_VERIFIED");
  assert.equal(unverifiedEnv.partnerFeedState, "NOT_VERIFIED");
  assert.equal(unverifiedEnv.activeSourceMode, "MANUAL_EVIDENCE");
  assert.equal(unverifiedEnv.liveRetrievalAvailable, false);
  assert.equal(unverifiedEnv.tiktokShopConnected, false);
});

test("authorized live source is accepted when runtime connector attestation is verified, and rejected when missing", () => {
  const verifiedAccess = authorizedLiveApiDataAccess();
  assert.equal(verifiedAccess.liveApiState, "LIVE_AUTHORIZED_SOURCE");

  const accepted = normalizeTikTokObservation(
    validManualObservationInput({
      sourceType: "OFFICIAL_TIKTOK_API",
      sourceIdentity: "tiktok-api:us-product-catalog",
      evidenceRef: "tiktok-api:observation:req-20261214-0001",
    }),
    { now: FIXED_NOW, dataAccess: verifiedAccess }
  );

  assert.equal(accepted.sourceAuthorizationState, "LIVE_AUTHORIZED_SOURCE");
  assert.equal(accepted.watchtowerSourceKind, "OFFICIAL_API");
  // Single API response alone MUST remain OBSERVED, never automatically VERIFIED
  assert.equal(accepted.truthState, "OBSERVED");

  // Same live claim under default unverified runtime is rejected fail-closed
  assert.throws(
    () =>
      normalizeTikTokObservation(
        validManualObservationInput({
          sourceType: "OFFICIAL_TIKTOK_API",
          sourceIdentity: "tiktok-api:us-product-catalog",
          evidenceRef: "tiktok-api:observation:req-20261214-0001",
        }),
        { now: FIXED_NOW, dataAccess: inspectTikTokDataAccess({}) }
      ),
    (err: unknown) =>
      err instanceof TikTokObservationValidationError &&
      err.code === "TIKTOK_LIVE_SOURCE_NOT_AUTHORIZED"
  );
});

test("manual evidence is accurately labeled MANUAL_EVIDENCE and never represented as live API data", () => {
  const normalized = normalizeTikTokObservation(validManualObservationInput(), {
    now: FIXED_NOW,
    dataAccess: inspectTikTokDataAccess({}),
  });
  assert.equal(normalized.sourceType, "MANUAL_EVIDENCE");
  assert.equal(normalized.watchtowerSourceKind, "MANUAL_EVIDENCE");
  assert.equal(normalized.sourceAuthorizationState, "MANUAL_EVIDENCE");
});

test("unauthorized scraping/cookie sources, unsupported source types, and invalid source/provider identities are rejected", () => {
  for (const unauthorizedSource of [
    "SCRAPED_TIKTOK_WEB",
    "SESSION_COOKIE_EXTRACT",
    "UNOFFICIAL_PROXY_API",
    "HEADLESS_BROWSER_BYPASS",
  ]) {
    assert.throws(
      () =>
        normalizeTikTokObservation(
          validManualObservationInput({ sourceType: unauthorizedSource }),
          { now: FIXED_NOW }
        ),
      (err: unknown) =>
        err instanceof TikTokObservationValidationError &&
        err.code === "TIKTOK_SOURCE_UNAUTHORIZED"
    );
  }

  assert.throws(
    () =>
      normalizeTikTokObservation(
        validManualObservationInput({ sourceType: "RSS_RANDOM_CHANNEL" }),
        { now: FIXED_NOW }
      ),
    (err: unknown) =>
      err instanceof TikTokObservationValidationError &&
      err.code === "TIKTOK_SOURCE_TYPE_UNSUPPORTED"
  );

  for (const badIdentity of [
    "",
    "  ",
    "a",
    "../escape",
    "bad identity spaces",
    "tiktok-api:forged-from-manual",
  ]) {
    assert.throws(
      () =>
        normalizeTikTokObservation(
          validManualObservationInput({ sourceIdentity: badIdentity }),
          { now: FIXED_NOW }
        ),
      (err: unknown) =>
        err instanceof TikTokObservationValidationError &&
        (err.code === "TIKTOK_SOURCE_IDENTITY_INVALID" ||
          err.code === "TIKTOK_SOURCE_UNAUTHORIZED")
    );
  }

  for (const badProvider of ["", "amazon", "awin-affiliate", "tiktok\u0000"]) {
    assert.throws(
      () =>
        normalizeTikTokObservation(
          validManualObservationInput({ providerIdentity: badProvider }),
          { now: FIXED_NOW }
        ),
      (err: unknown) =>
        err instanceof TikTokObservationValidationError &&
        err.code === "TIKTOK_PROVIDER_IDENTITY_INVALID"
    );
  }
});

// ============================================================================
// 2. Product Identity and Normalization
// ============================================================================

test("product identity, URL host allowlist, currency, price, and deterministic normalization enforce strict rules", () => {
  const left = normalizeTikTokObservation(
    validManualObservationInput({
      productId: "  TTS-SKU-9001  ",
      productName: "  Stainless   Steel   Spice   Rack ",
      productUrl:
        "https://SHOP.TIKTOK.COM/view/product/TTS-SKU-9001?z=9&utm_medium=social&a=1#frag",
      currency: "usd",
      price: 28.5,
    }),
    { now: FIXED_NOW }
  );

  const right = normalizeTikTokObservation(
    validManualObservationInput({
      productId: "tts-sku-9001",
      productName: "Stainless Steel Spice Rack",
      productUrl:
        "https://shop.tiktok.com/view/product/tts-sku-9001?a=1&z=9&utm_campaign=drop",
      currency: "USD",
      priceCents: 2850,
      price: undefined,
    }),
    { now: FIXED_NOW }
  );

  assert.equal(left.canonicalProductId, "tts-sku-9001");
  assert.equal(left.canonicalProductKey, "tiktok:product:tts-sku-9001");
  assert.equal(right.canonicalProductKey, left.canonicalProductKey);
  assert.equal(left.productName, "Stainless Steel Spice Rack");
  assert.equal(
    left.productUrl,
    "https://shop.tiktok.com/view/product/TTS-SKU-9001?a=1&z=9"
  );
  assert.equal(left.priceCents, 2850);
  assert.equal(right.priceCents, 2850);
  assert.equal(left.signalKey, right.signalKey);

  // Missing / malformed identities rejected
  for (const badId of ["", "x", "bad id", "../bad", "id\n1"]) {
    assert.throws(
      () =>
        normalizeTikTokObservation(
          validManualObservationInput({ productId: badId }),
          { now: FIXED_NOW }
        ),
      (err: unknown) =>
        err instanceof TikTokObservationValidationError &&
        err.code === "TIKTOK_PRODUCT_IDENTITY_INVALID"
    );
  }

  // Unsupported hosts rejected
  for (const unsupportedUrl of [
    "https://evil-tiktok.com/view/product/1729403920192837465",
    "https://www.amazon.com/dp/B001234567",
    "https://tiktok.com.attacker.example/item/123",
  ]) {
    assert.throws(
      () => normalizeTikTokProductUrl(unsupportedUrl),
      (err: unknown) =>
        err instanceof TikTokObservationValidationError &&
        err.code === "TIKTOK_PRODUCT_URL_HOST_UNSUPPORTED"
    );
  }

  // Invalid URLs rejected (HTTP, root path, userinfo, non-URL)
  for (const invalidUrl of [
    "http://shop.tiktok.com/view/product/1729403920192837465",
    "https://shop.tiktok.com/",
    "https://user:secret@shop.tiktok.com/view/product/1729403920192837465",
    "javascript:alert(1)",
    "not-a-url",
  ]) {
    assert.throws(
      () => normalizeTikTokProductUrl(invalidUrl),
      (err: unknown) =>
        err instanceof TikTokObservationValidationError &&
        err.code === "TIKTOK_PRODUCT_URL_INVALID"
    );
  }

  // Invalid currencies rejected
  for (const badCurrency of ["", "US", "DOLLAR", "XXX", "BTC", "123"]) {
    assert.throws(
      () =>
        normalizeTikTokObservation(
          validManualObservationInput({ currency: badCurrency }),
          { now: FIXED_NOW }
        ),
      (err: unknown) =>
        err instanceof TikTokObservationValidationError &&
        err.code === "TIKTOK_CURRENCY_INVALID"
    );
  }

  // Invalid prices rejected
  for (const badPriceOverride of [
    { price: 0 },
    { price: -12.5 },
    { price: "19.999" },
    { price: "NaN" },
    { price: Number.POSITIVE_INFINITY },
    { price: "", priceCents: 0 },
    { price: "10.00", priceCents: 1050 },
  ]) {
    assert.throws(
      () =>
        normalizeTikTokObservation(
          validManualObservationInput(badPriceOverride),
          { now: FIXED_NOW }
        ),
      (err: unknown) =>
        err instanceof TikTokObservationValidationError &&
        err.code === "TIKTOK_PRICE_INVALID"
    );
  }
});

test("duplicate observation identity in a batch is rejected cleanly while distinct observations pass", () => {
  const first = validManualObservationInput();
  const duplicateSameObservation = validManualObservationInput({
    productId: "  1729403920192837465 ",
  });
  const distinctSecond = validManualObservationInput({
    productId: "998877665544332211",
    productUrl: "https://shop.tiktok.com/view/product/998877665544332211",
    evidenceRef: "tiktok:manual-evidence:capture-20261214-second-02",
  });

  const batchResult = normalizeTikTokObservationBatch(
    [first, duplicateSameObservation, distinctSecond],
    { now: FIXED_NOW }
  );

  assert.equal(batchResult.accepted.length, 2);
  assert.equal(batchResult.rejected.length, 1);
  assert.equal(batchResult.rejected[0].index, 1);
  assert.equal(batchResult.rejected[0].code, "TIKTOK_DUPLICATE_OBSERVATION");
});

// ============================================================================
// 3. Metrics (5 Distinct States — Never Convert Missing to Zero)
// ============================================================================

test("metrics preserve explicit zero, positive, missing, unavailable, and unverified states separately and reject negatives/invalids", () => {
  const normalized = normalizeTikTokObservation(
    validManualObservationInput({
      demandMetrics: {
        unitsSold: 420, // positive
        activeCreatorCount: 0, // explicit zero
        // gmvCents omitted -> missing
        orderVelocityPerDay: { state: "UNAVAILABLE" }, // unavailable
        trendIndex: { state: "UNVERIFIED", value: 68 }, // unverified
      },
      engagementMetrics: {
        viewCount: 0, // explicit zero
        likeCount: 1500, // positive
        // commentCount omitted -> missing
        shareCount: "UNAVAILABLE", // unavailable
        saveCount: "UNVERIFIED", // unverified without number
      },
    }),
    { now: FIXED_NOW }
  );

  // Positive remains positive
  assert.equal(normalized.demandMetrics.unitsSold.state, "REPORTED_POSITIVE");
  assert.equal(normalized.demandMetrics.unitsSold.value, 420);
  assert.equal(normalized.engagementMetrics.likeCount.state, "REPORTED_POSITIVE");
  assert.equal(normalized.engagementMetrics.likeCount.value, 1500);

  // Explicit zero remains zero
  assert.equal(normalized.demandMetrics.activeCreatorCount.state, "REPORTED_ZERO");
  assert.equal(normalized.demandMetrics.activeCreatorCount.value, 0);
  assert.equal(normalized.engagementMetrics.viewCount.state, "REPORTED_ZERO");
  assert.equal(normalized.engagementMetrics.viewCount.value, 0);

  // Missing metric remains missing (null, NEVER 0)
  assert.equal(normalized.demandMetrics.gmvCents.state, "MISSING");
  assert.equal(normalized.demandMetrics.gmvCents.value, null);
  assert.equal(normalized.engagementMetrics.commentCount.state, "MISSING");
  assert.equal(normalized.engagementMetrics.commentCount.value, null);

  // Unavailable metric remains unavailable (null, NEVER 0)
  assert.equal(normalized.demandMetrics.orderVelocityPerDay.state, "UNAVAILABLE");
  assert.equal(normalized.demandMetrics.orderVelocityPerDay.value, null);
  assert.equal(normalized.engagementMetrics.shareCount.state, "UNAVAILABLE");
  assert.equal(normalized.engagementMetrics.shareCount.value, null);

  // Unverified metric remains unverified
  assert.equal(normalized.demandMetrics.trendIndex.state, "UNVERIFIED");
  assert.equal(normalized.demandMetrics.trendIndex.value, 68);
  assert.equal(normalized.demandMetrics.trendIndex.verified, false);
  assert.equal(
    normalized.demandMetrics.trendIndex.verificationState,
    "NOT_INDEPENDENTLY_VERIFIED"
  );
  assert.equal(normalized.engagementMetrics.saveCount.state, "UNVERIFIED");
  assert.equal(normalized.engagementMetrics.saveCount.value, null);

  // Negative counts rejected
  for (const neg of [-1, -500, "-3"]) {
    assert.throws(
      () =>
        normalizeTikTokObservation(
          validManualObservationInput({
            demandMetrics: { unitsSold: neg },
          }),
          { now: FIXED_NOW }
        ),
      (err: unknown) =>
        err instanceof TikTokObservationValidationError &&
        err.code === "TIKTOK_METRIC_NEGATIVE_INVALID"
    );
  }

  // Invalid metric values rejected (fractional integer count, >100 trendIndex, NaN, unknown key, contradictory state)
  for (const badDemandMetrics of [
    { unitsSold: 12.5 },
    { trendIndex: 105 },
    { unitsSold: "not-a-number" },
    { unitsSold: true },
    { unitsSold: { state: "MISSING", value: 10 } },
    { unitsSold: { state: "REPORTED_ZERO", value: 3 } },
    { fakeMetricName: 10 },
  ]) {
    assert.throws(
      () =>
        normalizeTikTokObservation(
          validManualObservationInput({ demandMetrics: badDemandMetrics }),
          { now: FIXED_NOW }
        ),
      (err: unknown) => err instanceof TikTokObservationValidationError
    );
  }
});

// ============================================================================
// 4. Freshness and Evidence
// ============================================================================

test("fresh observation is accepted while stale, future, missing-evidence, untrusted-evidence, and mismatched-evidence observations are rejected", () => {
  const fresh = normalizeTikTokObservation(
    validManualObservationInput({ observedAt: "2026-12-14T17:15:00.000Z" }),
    { now: FIXED_NOW }
  );
  assert.equal(fresh.freshnessState, "FRESH");

  // Stale (> 72 hours old) rejected
  assert.throws(
    () =>
      normalizeTikTokObservation(
        validManualObservationInput({ observedAt: "2026-12-10T12:00:00.000Z" }),
        { now: FIXED_NOW }
      ),
    (err: unknown) =>
      err instanceof TikTokObservationValidationError &&
      err.code === "TIKTOK_OBSERVATION_STALE"
  );

  // Future timestamp rejected
  assert.throws(
    () =>
      normalizeTikTokObservation(
        validManualObservationInput({ observedAt: "2026-12-14T18:05:00.000Z" }),
        { now: FIXED_NOW }
      ),
    (err: unknown) =>
      err instanceof TikTokObservationValidationError &&
      err.code === "TIKTOK_OBSERVATION_TIMESTAMP_FUTURE"
  );

  // Missing evidence rejected
  assert.throws(
    () =>
      normalizeTikTokObservation(
        validManualObservationInput({ evidenceRef: "" }),
        { now: FIXED_NOW }
      ),
    (err: unknown) =>
      err instanceof TikTokObservationValidationError &&
      err.code === "TIKTOK_EVIDENCE_REQUIRED"
  );

  // Invalid / untrusted evidence rejected
  for (const badEvidence of [
    "http://shop.tiktok.com/view/product/1729403920192837465",
    "https://scraper-bucket.example.com/dump.json",
    "file:///C:/temp/screenshot.png",
    "short",
  ]) {
    assert.throws(
      () =>
        normalizeTikTokObservation(
          validManualObservationInput({ evidenceRef: badEvidence }),
          { now: FIXED_NOW }
        ),
      (err: unknown) =>
        err instanceof TikTokObservationValidationError &&
        err.code === "TIKTOK_EVIDENCE_INVALID"
    );
  }

  // Evidence / source mismatch rejected (manual source claiming official API URN, or wrong product ID in evidence URL)
  assert.throws(
    () =>
      normalizeTikTokObservation(
        validManualObservationInput({
          sourceType: "MANUAL_EVIDENCE",
          evidenceRef: "tiktok-api:observation:forged-api-receipt-99",
        }),
        { now: FIXED_NOW }
      ),
    (err: unknown) =>
      err instanceof TikTokObservationValidationError &&
      err.code === "TIKTOK_EVIDENCE_SOURCE_MISMATCH"
  );

  assert.throws(
    () =>
      normalizeTikTokObservation(
        validManualObservationInput({
          productId: "1729403920192837465",
          evidenceRef: "https://shop.tiktok.com/view/product/9999999999999999999",
        }),
        { now: FIXED_NOW }
      ),
    (err: unknown) =>
      err instanceof TikTokObservationValidationError &&
      err.code === "TIKTOK_EVIDENCE_SOURCE_MISMATCH"
  );
});

// ============================================================================
// 5. Scoring and Economics
// ============================================================================

test("scoring is deterministic, keeps missing commission/costs unknown, holds incomplete economics, avoids guaranteed-profit claims, and never lets demand override authorization gates", () => {
  const normalized = normalizeTikTokObservation(validManualObservationInput(), {
    now: FIXED_NOW,
  });

  const scoreA = scoreTikTokObservation(normalized, { now: FIXED_NOW });
  const scoreB = scoreTikTokObservation(normalized, { now: FIXED_NOW });
  assert.deepEqual(scoreA, scoreB);

  // Missing commission and costs remain null (unknown), NEVER zero
  assert.equal(normalized.economics.economicsState, "INCOMPLETE_ECONOMICS");
  assert.equal(normalized.economics.verifiedAffiliateCommissionCents, null);
  assert.equal(normalized.economics.estimatedProductCostCents, null);
  assert.equal(normalized.economics.estimatedFulfillmentCostCents, null);
  assert.equal(normalized.economics.estimatedFeeReserveCents, null);
  assert.equal(normalized.economics.grossContributionCents, null);
  assert.equal(normalized.economics.grossMarginBps, null);

  // Incomplete economics produces a HOLD
  assert.equal(scoreA.holdStatus, "HELD");
  assert.equal(scoreA.observationEligibleForQualificationReview, false);
  assert.ok(scoreA.holdReasons.some((r) => r.includes("INCOMPLETE_ECONOMICS")));
  assert.doesNotMatch(scoreA.explanation, /guaranteed profit/i);

  // Poor evidence reduces confidence
  const weakEvidenceObs = normalizeTikTokObservation(
    validManualObservationInput({
      evidenceRef: "https://shop.tiktok.com/view/product/1729403920192837465",
      operatorCaptureNote: "",
      demandMetrics: { unitsSold: 420 },
      engagementMetrics: {},
    }),
    { now: FIXED_NOW }
  );
  const weakScore = scoreTikTokObservation(weakEvidenceObs, { now: FIXED_NOW });
  assert.equal(weakEvidenceObs.evidenceQuality, "WEAK_MANUAL_EVIDENCE");
  assert.ok(weakScore.confidenceScore < scoreA.confidenceScore);

  // Complete verified positive economics vs stale aging affects eligibility, while commercial authorization STILL stays blocked
  const viralVerifiedEconObs = normalizeTikTokObservation(
    validManualObservationInput({
      sourceType: "OFFICIAL_TIKTOK_API",
      sourceIdentity: "tiktok-api:us-product-catalog",
      evidenceRef: "tiktok-api:observation:req-20261214-777",
      verificationEvidenceRef: "watchtower-audit:tiktok:corroboration-777",
      independentVerificationConfirmed: true,
      demandMetrics: {
        unitsSold: 50_000,
        orderVelocityPerDay: 900,
        gmvCents: 50_000_000,
        activeCreatorCount: 400,
        trendIndex: 99,
      },
      engagementMetrics: {
        viewCount: 12_000_000,
        likeCount: 800_000,
        commentCount: 24_000,
        shareCount: 95_000,
        saveCount: 140_000,
      },
      economics: {
        commerceLane: "AFFILIATE_CANDIDATE",
        verifiedAffiliateCommissionCents: 450,
        commissionVerified: true,
        commissionEvidenceRef: "program:contract-450",
        estimatedFeeReserveCents: 90,
        feeReserveVerified: true,
      },
    }),
    {
      now: FIXED_NOW,
      dataAccess: authorizedLiveApiDataAccess(),
      serverVerification: trustedTestAttestation(
        "tiktok:product:1729403920192837465",
        "watchtower-audit:tiktok:corroboration-777"
      ),
    }
  );

  assert.equal(
    viralVerifiedEconObs.economics.economicsState,
    "KNOWN_POSITIVE_CONTRIBUTION"
  );
  assert.equal(viralVerifiedEconObs.economics.grossContributionCents, 360);

  const freshViralScore = scoreTikTokObservation(viralVerifiedEconObs, {
    now: FIXED_NOW,
  });
  assert.equal(freshViralScore.observationEligibleForQualificationReview, true);

  // Even at near-max demand + verified contribution, commercial authorization gates remain HELD/BLOCKED
  assert.equal(freshViralScore.holdStatus, "HELD");
  assert.equal(
    freshViralScore.commercialAuthorizationGate,
    "BLOCKED_OBSERVATION_DOES_NOT_GRANT_COMMERCIAL_AUTHORITY"
  );
  assert.equal(
    viralVerifiedEconObs.commercialAuthority.affiliatePromotionAuthorized,
    false
  );
  assert.equal(
    viralVerifiedEconObs.commercialAuthority.productPublicationAuthorized,
    false
  );

  // When re-evaluated after aging past 72h, stale evidence revokes qualification review eligibility
  const staleLaterScore = scoreTikTokObservation(viralVerifiedEconObs, {
    now: new Date("2026-12-19T18:00:00.000Z"),
  });
  assert.equal(staleLaterScore.freshnessState, "STALE");
  assert.equal(staleLaterScore.observationEligibleForQualificationReview, false);
  assert.ok(
    staleLaterScore.holdReasons.some((r) =>
      r.includes("STALE_OBSERVATION_EVIDENCE")
    )
  );
});

// ============================================================================
// 6. Watchtower Signal Bus Integration
// ============================================================================

test("Watchtower ingests DEMAND_OBSERVATION with idempotent replay, collision detection, truth-state rules, private-payload omission, and zero customer alerts", async () => {
  const store = createAppendOnlyMemoryWatchtowerStore();
  let customerAlertEvaluatorCalled = false;

  const obs = normalizeTikTokObservation(validManualObservationInput(), {
    now: FIXED_NOW,
  });
  const score = scoreTikTokObservation(obs, { now: FIXED_NOW });
  const signalInput = buildTikTokWatchtowerSignalInput(obs, score);

  // Validate against strict Watchtower signal policy
  const parsed = parseWatchtowerSignal(signalInput, FIXED_NOW);
  assert.equal(parsed.signalType, "DEMAND_OBSERVATION");
  assert.equal(parsed.subjectType, "PRODUCT");
  assert.equal(parsed.sourceKind, "MANUAL_EVIDENCE");
  assert.equal(parsed.truthState, "OBSERVED");

  // 1. First ingestion persists
  const first = await ingestWatchtowerSignal(signalInput, {
    now: FIXED_NOW,
    store,
    evaluateCustomerAlerts: async () => {
      customerAlertEvaluatorCalled = true;
      return { matched: 1, queued: 1, deduplicated: 0 };
    },
  });
  assert.equal(first.inserted, true);
  assert.equal(first.idempotentReplay, false);
  assert.equal(first.signal.signalType, "DEMAND_OBSERVATION");
  assert.equal(first.signal.subjectType, "PRODUCT");
  assert.equal(first.signal.truthState, "OBSERVED");
  assert.equal(first.projection.projection, "NO_CUSTOMER_ALERT");
  assert.equal(first.projection.queued, 0);
  assert.equal(customerAlertEvaluatorCalled, false);

  // 2. Same signal replay is idempotent
  const replay = await ingestWatchtowerSignal(signalInput, {
    now: FIXED_NOW,
    store,
  });
  assert.equal(replay.inserted, false);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.signal.id, first.signal.id);
  assert.equal(replay.signal.payloadDigest, first.signal.payloadDigest);
  assert.equal(store.inspectPublicSignals().length, 1);

  // 3. Same signalKey with changed evidence/digest raises WATCHTOWER_SIGNAL_KEY_COLLISION
  const mutatedObs = normalizeTikTokObservation(
    validManualObservationInput({
      signalKey: obs.signalKey,
      price: "39.99",
      evidenceRef: "tiktok:manual-evidence:capture-20261214-mutated-99",
    }),
    { now: FIXED_NOW }
  );
  const mutatedScore = scoreTikTokObservation(mutatedObs, { now: FIXED_NOW });
  const collidingInput = buildTikTokWatchtowerSignalInput(
    mutatedObs,
    mutatedScore
  );

  await assert.rejects(
    () => ingestWatchtowerSignal(collidingInput, { now: FIXED_NOW, store }),
    /WATCHTOWER_SIGNAL_KEY_COLLISION/
  );

  // 4. Different observation timestamp produces a new signalKey identity
  const laterObs = normalizeTikTokObservation(
    validManualObservationInput({
      observedAt: "2026-12-14T17:45:00.000Z",
      evidenceRef: "tiktok:manual-evidence:capture-20261214-spice-02",
    }),
    { now: FIXED_NOW }
  );
  assert.notEqual(laterObs.signalKey, obs.signalKey);
  assert.equal(laterObs.canonicalProductKey, obs.canonicalProductKey);

  // 5. VERIFIED requires actual independent verification evidence — and STILL emits zero customer alerts
  assert.throws(
    () =>
      normalizeTikTokObservation(
        validManualObservationInput({ truthState: "VERIFIED" }),
        { now: FIXED_NOW }
      ),
    (err: unknown) =>
      err instanceof TikTokObservationValidationError &&
      err.code === "TIKTOK_VERIFICATION_EVIDENCE_REQUIRED"
  );

  const verifiedObs = normalizeTikTokObservation(
    validManualObservationInput({
      observedAt: "2026-12-14T17:50:00.000Z",
      evidenceRef: "tiktok:manual-evidence:capture-20261214-verified-a",
      verificationEvidenceRef:
        "watchtower-audit:tiktok:independent-corroboration-b",
    }),
    {
      now: FIXED_NOW,
      serverVerification: trustedTestAttestation(
        "tiktok:product:1729403920192837465",
        "watchtower-audit:tiktok:independent-corroboration-b"
      ),
    }
  );
  assert.equal(verifiedObs.truthState, "VERIFIED");
  const verifiedSignalInput = buildTikTokWatchtowerSignalInput(
    verifiedObs,
    scoreTikTokObservation(verifiedObs, { now: FIXED_NOW })
  );
  assert.equal(
    projectWatchtowerSignalToCustomerAlert({
      signalKey: String(verifiedSignalInput.signalKey),
      signalType: "DEMAND_OBSERVATION",
      subjectType: "PRODUCT",
      subjectKey: verifiedObs.canonicalProductKey,
      truthState: "VERIFIED",
      evidenceRef: verifiedObs.evidenceRef,
      publicPayload: verifiedSignalInput.publicPayload as Record<string, unknown>,
    }),
    null
  );

  const verifiedIngest = await ingestWatchtowerSignal(verifiedSignalInput, {
    now: FIXED_NOW,
    store,
    evaluateCustomerAlerts: async () => {
      customerAlertEvaluatorCalled = true;
      return { matched: 1, queued: 1, deduplicated: 0 };
    },
  });
  assert.equal(verifiedIngest.signal.truthState, "VERIFIED");
  assert.equal(verifiedIngest.projection.projection, "NO_CUSTOMER_ALERT");
  assert.equal(customerAlertEvaluatorCalled, false);

  // 6. Conflicting credible evidence becomes CONFLICT
  const conflictObs = normalizeTikTokObservation(
    validManualObservationInput({
      observedAt: "2026-12-14T17:55:00.000Z",
      price: "49.00",
      evidenceRef: "tiktok:manual-evidence:capture-20261214-conflict-c",
    }),
    {
      now: FIXED_NOW,
      priorObservations: [
        {
          evidenceRef: obs.evidenceRef,
          observedAt: obs.observedAt,
          priceCents: obs.priceCents,
          currency: obs.currency,
          unitsSold: 420,
        },
      ],
    }
  );
  assert.equal(conflictObs.truthState, "CONFLICT");
  assert.ok(conflictObs.conflictReasons.length > 0);

  // 7. Public signal inspection omits privatePayload by construction
  for (const row of store.inspectPublicSignals()) {
    assert.equal("privatePayload" in row, false);
  }
});

// ============================================================================
// 7. Admin API, Security, and Cockpit Non-Regression Boundaries
// ============================================================================

test("admin TikTok scout endpoint enforces authentication, size limits, source/evidence gates, collision handling, private-payload omission, and zero side effects", async () => {
  const prevAdminToken = process.env.NORVANA_ADMIN_API_TOKEN;
  const prevSessionSecret = process.env.NORVANA_ADMIN_SESSION_SECRET;
  const TEST_TOKEN = "test-admin-recovery-token-tiktok-r0";
  process.env.NORVANA_ADMIN_API_TOKEN = TEST_TOKEN;
  delete process.env.NORVANA_ADMIN_SESSION_SECRET;

  try {
    const store = createAppendOnlyMemoryWatchtowerStore();
    const handlers = createTikTokScoutRouteHandlers({
      now: () => FIXED_NOW,
      getDataAccess: () => inspectTikTokDataAccess({}),
      store,
    });

    // 1. Unauthenticated GET & POST rejected (401)
    const unauthGet = await handlers.GET(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout")
    );
    assert.equal(unauthGet.status, 401);

    const unauthPost = await handlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validManualObservationInput()),
      })
    );
    assert.equal(unauthPost.status, 401);

    // 2. Malformed JSON & oversized request handled safely (400 / 413)
    const malformedRes = await handlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: "{bad-json",
      })
    );
    assert.equal(malformedRes.status, 400);

    const oversizedRes = await handlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify({ filler: "x".repeat(40_000) }),
      })
    );
    assert.equal(oversizedRes.status, 413);

    // 3. Unauthorized live source claim rejected (403)
    const unauthSourceRes = await handlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify(
          validManualObservationInput({
            sourceType: "OFFICIAL_TIKTOK_API",
            sourceIdentity: "tiktok-api:us-catalog",
            evidenceRef: "tiktok-api:observation:unverified-1234",
          })
        ),
      })
    );
    assert.equal(unauthSourceRes.status, 403);

    // 4. Invalid evidence rejected (400)
    const badEvidenceRes = await handlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify(
          validManualObservationInput({
            evidenceRef: "https://untrusted.example.org/evidence",
          })
        ),
      })
    );
    assert.equal(badEvidenceRes.status, 400);

    // 5. Valid manual observation ingested (201), held for incomplete economics, zero commercial side effects, no secrets
    const validPayload = validManualObservationInput();
    const createRes = await handlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify(validPayload),
      })
    );
    assert.equal(createRes.status, 201);
    const createdBody = await createRes.json();
    assert.equal(createdBody.ok, true);
    assert.equal(createdBody.persisted, true);
    assert.equal(createdBody.watchtower.inserted, true);
    assert.equal(createdBody.watchtower.idempotentReplay, false);
    assert.equal(createdBody.watchtower.signal.truthState, "OBSERVED");
    assert.equal(
      createdBody.watchtower.projection.projection,
      "NO_CUSTOMER_ALERT"
    );
    assert.equal(createdBody.economics.economicsState, "INCOMPLETE_ECONOMICS");
    assert.equal(createdBody.scoring.holdStatus, "HELD");
    assert.equal(createdBody.privatePayloadIncluded, false);
    assert.deepEqual(createdBody.commercialEffects, {
      affiliateApproved: false,
      productImported: false,
      productPublished: false,
      storefrontPlaced: false,
      customerAlertSent: false,
      purchaseExecuted: false,
      adSpendTriggered: false,
    });
    assert.equal(JSON.stringify(createdBody).includes(TEST_TOKEN), false);

    // 6. Replaying identical observation returns 200 with idempotentReplay=true
    const replayRes = await handlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify(validPayload),
      })
    );
    assert.equal(replayRes.status, 200);
    const replayBody = await replayRes.json();
    assert.equal(replayBody.watchtower.idempotentReplay, true);
    assert.equal(
      replayBody.watchtower.signal.id,
      createdBody.watchtower.signal.id
    );

    // 7. Changing evidence under same signalKey triggers 409 WATCHTOWER_SIGNAL_KEY_COLLISION
    const collisionRes = await handlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify(
          validManualObservationInput({
            signalKey: createdBody.watchtower.signal.signalKey,
            evidenceRef: "tiktok:manual-evidence:capture-20261214-tampered-02",
          })
        ),
      })
    );
    assert.equal(collisionRes.status, 409);
    const collisionBody = await collisionRes.json();
    assert.equal(collisionBody.code, "WATCHTOWER_SIGNAL_KEY_COLLISION");

    // 8. Conflicting second observation for same product at new timestamp becomes CONFLICT automatically
    const conflictRes = await handlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify(
          validManualObservationInput({
            observedAt: "2026-12-14T17:20:00.000Z",
            price: "59.99",
            evidenceRef: "tiktok:manual-evidence:capture-20261214-disagree-03",
          })
        ),
      })
    );
    assert.equal(conflictRes.status, 201);
    const conflictBody = await conflictRes.json();
    assert.equal(conflictBody.watchtower.signal.truthState, "CONFLICT");

    // 9. GET returns public signals without privatePayload
    const readRes = await handlers.GET(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout?limit=10", {
        headers: { "x-norvana-admin-token": TEST_TOKEN },
      })
    );
    assert.equal(readRes.status, 200);
    const readBody = await readRes.json();
    assert.equal(readBody.privatePayloadIncluded, false);
    assert.equal(readBody.signals.length, 2);
    for (const sig of readBody.signals) {
      assert.equal("privatePayload" in sig, false);
    }

    // 10. Default Postgres handler fails honestly (503 persisted=false) when DB is unreachable
    const offlineRes = await defaultPostHandler(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify(
          validManualObservationInput({
            observedAt: new Date(Date.now() - 60_000).toISOString(),
          })
        ),
      })
    );
    assert.equal(offlineRes.status, 503);
    const offlineBody = await offlineRes.json();
    assert.equal(offlineBody.persisted, false);
    assert.equal(offlineBody.code, "TIKTOK_HISTORY_LOOKUP_UNAVAILABLE");
    assert.equal(
      JSON.stringify(offlineBody).includes("norvana_offline_test"),
      false
    );
  } finally {
    if (prevAdminToken === undefined) {
      delete process.env.NORVANA_ADMIN_API_TOKEN;
    } else {
      process.env.NORVANA_ADMIN_API_TOKEN = prevAdminToken;
    }
    if (prevSessionSecret !== undefined) {
      process.env.NORVANA_ADMIN_SESSION_SECRET = prevSessionSecret;
    }
  }
});

test("cockpit and API preserve seeded scout picks, CJ discovery, private-payload omission, and zero product/alert mutations", async () => {
  // Five preserved seeded scout picks remain untouched
  assert.equal(SEEDED_SCOUT_PICKS.length, 5);
  assert.equal(
    SEEDED_SCOUT_PICKS.some((p) => p.sku.toLowerCase().includes("tiktok")),
    false
  );

  const routeSource = await readFile(
    new URL("../src/app/api/admin/tiktok/scout/route.ts", import.meta.url),
    "utf8"
  );
  const serviceSource = await readFile(
    new URL("../src/lib/watchtower/tiktok-scout-service.ts", import.meta.url),
    "utf8"
  );
  assert.match(routeSource, /export\s*\{\s*GET,\s*POST\s*\}/);
  assert.match(serviceSource, /requireCurrentRecoveryAdmin/);
  assert.match(serviceSource, /requireCurrentRecoveryAdminRead/);
  assert.match(serviceSource, /privatePayloadIncluded:\s*false/);
  assert.doesNotMatch(
    serviceSource,
    /privatePayload:\s*watchtowerSignals\.privatePayload/
  );
  assert.doesNotMatch(
    serviceSource,
    /\.insert\(products\)|\.update\(products\)|sendEmail|sendSms|twilio|resend/i
  );

  const cockpitSource = await readFile(
    new URL("../src/app/admin/cockpit/page.tsx", import.meta.url),
    "utf8"
  );
  assert.match(
    cockpitSource,
    /SEEDED_SCOUT_PICKS/
  );
  assert.match(cockpitSource, /TikTokObservationScout/);
  assert.doesNotMatch(
    cockpitSource,
    /privatePayload:\s*watchtowerSignals\.privatePayload/
  );

  // Production guard: in-memory Watchtower store is strictly forbidden when NODE_ENV === "production"
  const prevNodeEnv = process.env.NODE_ENV;
  (process.env as Record<string, string | undefined>).NODE_ENV = "production";
  try {
    const prodMemoryStore = createAppendOnlyMemoryWatchtowerStore();
    assert.throws(
      () => createTikTokScoutRouteHandlers({ store: prodMemoryStore }),
      /WATCHTOWER_TEST_OVERRIDES_FORBIDDEN_OUTSIDE_EXPLICIT_TEST_CONTEXT/
    );
    const obs = normalizeTikTokObservation(validManualObservationInput(), {
      now: FIXED_NOW,
    });
    const signalInput = buildTikTokWatchtowerSignalInput(
      obs,
      scoreTikTokObservation(obs, { now: FIXED_NOW })
    );
    await assert.rejects(
      () =>
        ingestWatchtowerSignal(signalInput, {
          now: FIXED_NOW,
          store: prodMemoryStore,
        }),
      /WATCHTOWER_MEMORY_STORE_FORBIDDEN_OUTSIDE_EXPLICIT_TEST_CONTEXT/
    );
  } finally {
    if (prevNodeEnv === undefined) {
      delete (process.env as Record<string, string | undefined>).NODE_ENV;
    } else {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    }
  }
});

test("memory Watchtower stores require explicit test-only opt-in at both injection boundaries", async () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalMemoryStoreOptIn =
    process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS;

  const obs = normalizeTikTokObservation(validManualObservationInput(), {
    now: FIXED_NOW,
  });
  const signalInput = buildTikTokWatchtowerSignalInput(
    obs,
    scoreTikTokObservation(obs, { now: FIXED_NOW })
  );

  const deniedContexts = [
    { nodeEnv: "production", optIn: "1" },
    { nodeEnv: "development", optIn: "1" },
    { nodeEnv: undefined, optIn: "1" },
    { nodeEnv: "test", optIn: undefined },
    { nodeEnv: "test", optIn: "0" },
  ];

  try {
    for (const context of deniedContexts) {
      if (context.nodeEnv === undefined) {
        delete mutableProcessEnv.NODE_ENV;
      } else {
        mutableProcessEnv.NODE_ENV = context.nodeEnv;
      }

      if (context.optIn === undefined) {
        delete process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS;
      } else {
        process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS =
          context.optIn;
      }

      const store = createAppendOnlyMemoryWatchtowerStore();

      assert.throws(
        () => createTikTokScoutRouteHandlers({ store }),
        /WATCHTOWER_TEST_OVERRIDES_FORBIDDEN_OUTSIDE_EXPLICIT_TEST_CONTEXT/
      );

      await assert.rejects(
        () =>
          ingestWatchtowerSignal(signalInput, {
            now: FIXED_NOW,
            store: createAppendOnlyMemoryWatchtowerStore(),
          }),
        /WATCHTOWER_MEMORY_STORE_FORBIDDEN_OUTSIDE_EXPLICIT_TEST_CONTEXT/
      );
    }

    mutableProcessEnv.NODE_ENV = "test";
    process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS = "1";

    assert.doesNotThrow(() =>
      createTikTokScoutRouteHandlers({
        store: createAppendOnlyMemoryWatchtowerStore(),
      })
    );
  } finally {
    if (originalNodeEnv === undefined) {
      delete mutableProcessEnv.NODE_ENV;
    } else {
      mutableProcessEnv.NODE_ENV = originalNodeEnv;
    }

    if (originalMemoryStoreOptIn === undefined) {
      delete process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS;
    } else {
      process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS =
        originalMemoryStoreOptIn;
    }
  }
});
test("partner feed authorization, engagement-unauthorized sources, negative/unverified economics states, and strict public-key policy bounds behave deterministically", () => {
  // 1. Partner feed accepted only with verified partner feed attestation
  const partnerAccess = inspectTikTokDataAccess(
    {},
    { partnerFeedAuthorized: true, partnerFeedVerified: true }
  );
  assert.equal(partnerAccess.partnerFeedState, "LIVE_AUTHORIZED_SOURCE");

  const partnerObs = normalizeTikTokObservation(
    validManualObservationInput({
      sourceType: "AUTHORIZED_PARTNER_FEED",
      sourceIdentity: "partner:qualified-tiktok-feed",
      evidenceRef: "partner-feed:tiktok:qualified-batch-001",
      engagementMetrics: {},
    }),
    {
      now: FIXED_NOW,
      dataAccess: partnerAccess,
      engagementAuthorized: false,
    }
  );
  assert.equal(partnerObs.watchtowerSourceKind, "PARTNER_FEED");
  assert.equal(partnerObs.sourceAuthorizationState, "LIVE_AUTHORIZED_SOURCE");
  // When engagementAuthorized=false, omitted engagement metrics are marked UNAVAILABLE (never 0)
  assert.equal(partnerObs.engagementMetrics.viewCount.state, "UNAVAILABLE");
  assert.equal(partnerObs.engagementMetrics.viewCount.value, null);

  // Submitting numeric engagement metrics when engagementAuthorized=false is rejected
  assert.throws(
    () =>
      normalizeTikTokObservation(
        validManualObservationInput({
          sourceType: "AUTHORIZED_PARTNER_FEED",
          sourceIdentity: "partner:qualified-tiktok-feed",
          evidenceRef: "partner-feed:tiktok:qualified-batch-001",
          engagementMetrics: { viewCount: 5000 },
        }),
        {
          now: FIXED_NOW,
          dataAccess: partnerAccess,
          engagementAuthorized: false,
        }
      ),
    (err: unknown) =>
      err instanceof TikTokObservationValidationError &&
      err.code === "TIKTOK_ENGAGEMENT_METRICS_NOT_AUTHORIZED"
  );

  // 2. Economics: UNVERIFIED_ASSUMPTIONS vs KNOWN_NEGATIVE_CONTRIBUTION
  const unverifiedSupplierEcon = normalizeTikTokObservation(
    validManualObservationInput({
      price: "30.00",
      economics: {
        commerceLane: "SUPPLIER_CANDIDATE",
        estimatedProductCostCents: 1100,
        productCostVerified: false,
        estimatedFulfillmentCostCents: 650,
        fulfillmentCostVerified: true,
        estimatedFeeReserveCents: 350,
        feeReserveVerified: true,
      },
    }),
    { now: FIXED_NOW }
  );
  assert.equal(
    unverifiedSupplierEcon.economics.economicsState,
    "UNVERIFIED_ASSUMPTIONS"
  );
  assert.equal(unverifiedSupplierEcon.economics.grossContributionCents, 900);
  assert.equal(unverifiedSupplierEcon.economics.assumptionsVerified, false);

  const negativeSupplierEcon = normalizeTikTokObservation(
    validManualObservationInput({
      price: "20.00",
      economics: {
        commerceLane: "SUPPLIER_CANDIDATE",
        estimatedProductCostCents: 1400,
        productCostVerified: true,
        estimatedFulfillmentCostCents: 600,
        fulfillmentCostVerified: true,
        estimatedFeeReserveCents: 250,
        feeReserveVerified: true,
      },
    }),
    { now: FIXED_NOW }
  );
  assert.equal(
    negativeSupplierEcon.economics.economicsState,
    "KNOWN_NEGATIVE_CONTRIBUTION"
  );
  assert.equal(negativeSupplierEcon.economics.grossContributionCents, -250);
  const negScore = scoreTikTokObservation(negativeSupplierEcon, {
    now: FIXED_NOW,
  });
  assert.equal(negScore.observationEligibleForQualificationReview, false);
  assert.ok(
    negScore.holdReasons.some((r) =>
      r.includes("KNOWN_NEGATIVE_CONTRIBUTION")
    )
  );

  // 3. New Watchtower PUBLIC_KEYS reject out-of-range scores, non-HTTPS URLs, and invalid status tokens
  const validSignal = buildTikTokWatchtowerSignalInput(
    partnerObs,
    scoreTikTokObservation(partnerObs, { now: FIXED_NOW })
  );
  for (const invalidPublicOverride of [
    { observationScore: 101 },
    { confidenceScore: -1 },
    { completenessPct: 55.5 },
    { productUrl: "http://shop.tiktok.com/view/product/1729403920192837465" },
    { productUrl: "https://user:pass@shop.tiktok.com/view/product/1729403920192837465" },
    { providerSlug: "UPPERCASE BAD SLUG" },
    { sourceStatus: "lowercase-invalid" },
    { economicsState: "bad state!" },
  ]) {
    assert.throws(
      () =>
        parseWatchtowerSignal(
          {
            ...validSignal,
            publicPayload: {
              ...(validSignal.publicPayload as Record<string, unknown>),
              ...invalidPublicOverride,
            },
          },
          FIXED_NOW
        ),
      /WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_INVALID/
    );
  }
});

test("security remediation: server-only VERIFIED promotion ignores client independentVerificationConfirmed and rejects fabricated/missing server records", async () => {
  // 1. Client-supplied independentVerificationConfirmed: true without serverVerification stays OBSERVED
  const spoofedObs = normalizeTikTokObservation(
    validManualObservationInput({
      evidenceRef: "tiktok:manual-evidence:capture-spoof-1",
      verificationEvidenceRef: "watchtower-audit:tiktok:client-claim-1",
      independentVerificationConfirmed: true,
    }),
    { now: FIXED_NOW }
  );
  assert.equal(spoofedObs.truthState, "OBSERVED");

  // 2. Requesting VERIFIED without serverVerification or with unverified/mismatched attestation is rejected
  for (const serverVerification of [
    undefined,
    null,
    {
      verified: false,
      verificationEvidenceRef: "watchtower-audit:tiktok:client-claim-2",
      verifiedBy: "watchtower-audit-service",
      verifiedAt: FIXED_NOW.toISOString(),
    },
    {
      verified: true,
      verificationEvidenceRef: "watchtower-audit:tiktok:different-ref",
      verifiedBy: "watchtower-audit-service",
      verifiedAt: FIXED_NOW.toISOString(),
    },
  ]) {
    assert.throws(
      () =>
        normalizeTikTokObservation(
          validManualObservationInput({
            truthState: "VERIFIED",
            verificationEvidenceRef: "watchtower-audit:tiktok:client-claim-2",
          }),
          { now: FIXED_NOW, serverVerification }
        ),
      (err: unknown) =>
        err instanceof TikTokObservationValidationError &&
        err.code === "TIKTOK_VERIFICATION_EVIDENCE_REQUIRED"
    );
  }

  // 3. Route handler rejects fabricated verificationEvidenceRef when server resolver returns null
  const store = createAppendOnlyMemoryWatchtowerStore();
  const denyHandlers = createTikTokScoutRouteHandlers({
    now: () => FIXED_NOW,
    store,
    requireAdminWrite: async () => null,
    requireAdminRead: async () => null,
    verifyServerEvidence: async () => null,
  });

  const fabricatedRes = await denyHandlers.POST(
    new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(
        validManualObservationInput({
          truthState: "VERIFIED",
          verificationEvidenceRef: "watchtower-audit:tiktok:fabricated-ref",
        })
      ),
    })
  );
  assert.equal(fabricatedRes.status, 400);
  const fabricatedJson = await fabricatedRes.json();
  assert.equal(fabricatedJson.code, "TIKTOK_VERIFICATION_EVIDENCE_REQUIRED");
  assert.equal(store.inspectPublicSignals().length, 0);

  // 4. Legitimate server-validated verification promotes to VERIFIED
  const allowHandlers = createTikTokScoutRouteHandlers({
    now: () => FIXED_NOW,
    store,
    requireAdminWrite: async () => null,
    requireAdminRead: async () => null,
    verifyServerEvidence: async ({
      canonicalProductKey,
      verificationEvidenceRef,
    }) => trustedTestAttestation(canonicalProductKey, verificationEvidenceRef),
  });

  const verifiedRes = await allowHandlers.POST(
    new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(
        validManualObservationInput({
          truthState: "VERIFIED",
          verificationEvidenceRef: "watchtower-audit:tiktok:legit-receipt-123",
        })
      ),
    })
  );
  assert.equal(verifiedRes.status, 201);
  const verifiedJson = await verifiedRes.json();
  assert.equal(verifiedJson.watchtower.signal.truthState, "VERIFIED");
  assert.equal(store.inspectPublicSignals().length, 1);
});

test("security remediation: historical evidence lookup fails closed on DB error and succeeds on empty history", async () => {
  // 1. Failing history lookup returns 503 HELD and never ingests
  const baseStore = createAppendOnlyMemoryWatchtowerStore();
  const failingStore = {
    ...baseStore,
    listPublicSignals: async () => {
      throw new Error("PG_CONNECTION_REFUSED");
    },
  };

  const failingHandlers = createTikTokScoutRouteHandlers({
    now: () => FIXED_NOW,
    store: failingStore,
    requireAdminWrite: async () => null,
    requireAdminRead: async () => null,
  });

  const heldRes = await failingHandlers.POST(
    new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validManualObservationInput()),
    })
  );
  assert.equal(heldRes.status, 503);
  const heldJson = await heldRes.json();
  assert.equal(heldJson.code, "TIKTOK_HISTORY_LOOKUP_UNAVAILABLE");
  assert.equal(heldJson.holdStatus, "HELD");
  assert.equal(heldJson.persisted, false);
  assert.equal(heldJson.observationEligibleForQualificationReview, false);
  assert.equal(baseStore.inspectPublicSignals().length, 0);

  // 2. Empty history succeeds cleanly and persists as OBSERVED
  const emptyHistoryHandlers = createTikTokScoutRouteHandlers({
    now: () => FIXED_NOW,
    store: baseStore,
    requireAdminWrite: async () => null,
    requireAdminRead: async () => null,
  });
  const okRes = await emptyHistoryHandlers.POST(
    new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validManualObservationInput()),
    })
  );
  assert.equal(okRes.status, 201);
  const okJson = await okRes.json();
  assert.equal(okJson.persisted, true);
  assert.equal(okJson.watchtower.signal.truthState, "OBSERVED");
});

test("security remediation: public URL sanitization strips unsafe params/fragments and rejects credentials, ports, and non-TikTok hosts", () => {
  // 1. Adapter strips unsafe query params and hash fragments while preserving clean canonical URL
  const sanitizedObs = normalizeTikTokObservation(
    validManualObservationInput({
      productUrl:
        "https://shop.tiktok.com/view/product/1729403920192837465?token=secret123&ttwid=abc&utm_source=x&variant=blue#private-frag",
    }),
    { now: FIXED_NOW }
  );
  assert.equal(
    sanitizedObs.productUrl,
    "https://shop.tiktok.com/view/product/1729403920192837465?variant=blue"
  );

  // 2. Adapter rejects credentials, custom ports, and non-TikTok hosts
  for (const badUrl of [
    "https://user:pass@shop.tiktok.com/view/product/1729403920192837465",
    "https://shop.tiktok.com:8443/view/product/1729403920192837465",
    "https://evil.example/view/product/1729403920192837465",
  ]) {
    assert.throws(
      () =>
        normalizeTikTokObservation(
          validManualObservationInput({ productUrl: badUrl }),
          { now: FIXED_NOW }
        ),
      TikTokObservationValidationError
    );
  }

  // 3. Watchtower signal-policy rejects fragments, ports, unsafe params, and non-TikTok hosts on tiktok subjects
  const baseSignal = buildTikTokWatchtowerSignalInput(
    sanitizedObs,
    scoreTikTokObservation(sanitizedObs, { now: FIXED_NOW })
  );
  for (const unsafePublicUrl of [
    "https://shop.tiktok.com/view/product/1729403920192837465#frag",
    "https://shop.tiktok.com:8443/view/product/1729403920192837465",
    "https://shop.tiktok.com/view/product/1729403920192837465?session=xyz",
    "https://shop.tiktok.com/view/product/1729403920192837465?q=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0",
    "https://evil.example/view/product/1729403920192837465",
  ]) {
    assert.throws(
      () =>
        parseWatchtowerSignal(
          {
            ...baseSignal,
            publicPayload: {
              ...(baseSignal.publicPayload as Record<string, unknown>),
              productUrl: unsafePublicUrl,
            },
          },
          FIXED_NOW
        ),
      /WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_INVALID/
    );
  }
});

test("security remediation: test-only dependency injection (now, evaluateCustomerAlerts, route deps) is blocked outside explicit test context", async () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalOptIn = process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS;

  const obs = normalizeTikTokObservation(validManualObservationInput(), {
    now: FIXED_NOW,
  });
  const signalInput = buildTikTokWatchtowerSignalInput(
    obs,
    scoreTikTokObservation(obs, { now: FIXED_NOW })
  );

  try {
    for (const ctx of [
      { nodeEnv: "production", optIn: "1" },
      { nodeEnv: "development", optIn: "1" },
      { nodeEnv: undefined, optIn: "1" },
      { nodeEnv: "test", optIn: undefined },
    ]) {
      if (ctx.nodeEnv === undefined) {
        delete mutableProcessEnv.NODE_ENV;
      } else {
        mutableProcessEnv.NODE_ENV = ctx.nodeEnv;
      }
      if (ctx.optIn === undefined) {
        delete process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS;
      } else {
        process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS = ctx.optIn;
      }

      await assert.rejects(
        () =>
          ingestWatchtowerSignal(signalInput, {
            evaluateCustomerAlerts: async () => ({}),
          }),
        /WATCHTOWER_TEST_EVALUATOR_FORBIDDEN_OUTSIDE_EXPLICIT_TEST_CONTEXT/
      );

      await assert.rejects(
        () => ingestWatchtowerSignal(signalInput, { now: FIXED_NOW }),
        /WATCHTOWER_TEST_CLOCK_FORBIDDEN_OUTSIDE_EXPLICIT_TEST_CONTEXT/
      );

      assert.throws(
        () => createTikTokScoutRouteHandlers({ now: () => FIXED_NOW }),
        /WATCHTOWER_TEST_OVERRIDES_FORBIDDEN_OUTSIDE_EXPLICIT_TEST_CONTEXT/
      );
      assert.throws(
        () =>
          createTikTokScoutRouteHandlers({
            verifyServerEvidence: async () => null,
          }),
        /WATCHTOWER_TEST_OVERRIDES_FORBIDDEN_OUTSIDE_EXPLICIT_TEST_CONTEXT/
      );
    }
  } finally {
    if (originalNodeEnv === undefined) {
      delete mutableProcessEnv.NODE_ENV;
    } else {
      mutableProcessEnv.NODE_ENV = originalNodeEnv;
    }
    if (originalOptIn === undefined) {
      delete process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS;
    } else {
      process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS = originalOptIn;
    }
  }
});

function createMemoryVerificationReceiptStore(): TikTokVerificationReceiptStore & {
  rows: ActionReceiptVerificationRecord[];
} {
  const rows: ActionReceiptVerificationRecord[] = [];
  let nextId = 1;
  return {
    rows,
    async findLatestProductVerificationReceipt(
      canonicalProductKey,
      verificationEvidenceRef
    ) {
      return (
        rows
          .filter((r) => {
            const details =
              r.details &&
              typeof r.details === "object" &&
              !Array.isArray(r.details)
                ? r.details
                : null;
            return (
              r.actionType === "TIKTOK_OBSERVATION_VERIFICATION" &&
              r.subjectType === "PRODUCT" &&
              r.subjectId === canonicalProductKey &&
              details?.verificationEvidenceRef === verificationEvidenceRef
            );
          })
          .sort((a, b) => b.id - a.id)[0] ?? null
      );
    },
    async insertVerificationReceipt(input) {
      const record: ActionReceiptVerificationRecord = {
        id: nextId++,
        actionType: input.actionType,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        status: input.status,
        actor: input.actor,
        details: input.details,
        createdAt: input.createdAt,
      };
      rows.push(record);
      return record;
    },
  };
}

test("provenance closure: trusted receipt issuer, revocation, attestation boundary, and fail-closed lookup", async () => {
  const prevAdminToken = process.env.NORVANA_ADMIN_API_TOKEN;
  const TEST_TOKEN = "norvana-provenance-test-token-123456";
  process.env.NORVANA_ADMIN_API_TOKEN = TEST_TOKEN;

  try {
    const store = createAppendOnlyMemoryWatchtowerStore();
    const receiptStore = createMemoryVerificationReceiptStore();

    const scoutHandlers = createTikTokScoutRouteHandlers({
      now: () => FIXED_NOW,
      store,
      verifyServerEvidence: async ({
        canonicalProductKey,
        verificationEvidenceRef,
      }) => {
        const latest =
          await receiptStore.findLatestProductVerificationReceipt(
            canonicalProductKey,
            verificationEvidenceRef
          );
        return resolveAttestationFromReceiptRowsForTests(
          latest ? [latest] : [],
          {
            canonicalProductKey,
            verificationEvidenceRef,
          }
        );
      },
    });

    const verifyHandlers = createTikTokVerificationRouteHandlers({
      now: () => FIXED_NOW,
      store,
      receiptStore,
    });

    const evidenceRef = "watchtower-audit:tiktok:provenance-ref-01";
    const productKey = "tiktok:product:1729403920192837465";

    // 1. Unauthorized receipt issuance rejected (401)
    const unauthIssue = await verifyHandlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          productId: "1729403920192837465",
          verificationEvidenceRef: evidenceRef,
        }),
      })
    );
    assert.equal(unauthIssue.status, 401);

    // 2. Client-supplied forbidden fields (serverValidated, status, actor) rejected (400)
    for (const forbidden of [
      { serverValidated: true },
      { status: "VERIFIED" },
      { actor: "spoofed-actor" },
    ]) {
      const forbiddenRes = await verifyHandlers.POST(
        new NextRequest("http://localhost:3000/api/admin/tiktok/verify", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-norvana-admin-token": TEST_TOKEN,
          },
          body: JSON.stringify({
            productId: "1729403920192837465",
            verificationEvidenceRef: evidenceRef,
            ...forbidden,
          }),
        })
      );
      assert.equal(forbiddenRes.status, 400);
      assert.equal(
        (await forbiddenRes.json()).code,
        "TIKTOK_RECEIPT_CLIENT_FIELDS_FORBIDDEN"
      );
    }

    // 3. Cannot issue receipt before an observation exists for the product (409)
    const missingObsRes = await verifyHandlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify({
          productId: "1729403920192837465",
          verificationEvidenceRef: evidenceRef,
        }),
      })
    );
    assert.equal(missingObsRes.status, 409);
    assert.equal(
      (await missingObsRes.json()).code,
      "TIKTOK_OBSERVATION_REQUIRED_FOR_VERIFICATION"
    );

    // 4. Existing valid OBSERVED ingestion succeeds
    const observedRes = await scoutHandlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify(validManualObservationInput()),
      })
    );
    assert.equal(observedRes.status, 201);
    assert.equal(
      (await observedRes.json()).watchtower.signal.truthState,
      "OBSERVED"
    );

    // 5. Caller-constructed ServerVerificationAttestation object literal is rejected by normalizeTikTokObservation AND scout route
    const forgedAttestation = {
      verified: true,
      verificationEvidenceRef: evidenceRef,
      verifiedBy: "forged-caller",
      verifiedAt: FIXED_NOW.toISOString(),
    };
    assert.throws(
      () =>
        normalizeTikTokObservation(
          validManualObservationInput({
            truthState: "VERIFIED",
            verificationEvidenceRef: evidenceRef,
          }),
          { now: FIXED_NOW, serverVerification: forgedAttestation }
        ),
      (err: unknown) =>
        err instanceof TikTokObservationValidationError &&
        err.code === "TIKTOK_VERIFICATION_EVIDENCE_REQUIRED"
    );

    const smuggledRes = await scoutHandlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify({
          ...validManualObservationInput({
            truthState: "VERIFIED",
            verificationEvidenceRef: evidenceRef,
          }),
          serverVerification: forgedAttestation,
        }),
      })
    );
    assert.equal(smuggledRes.status, 400);
    assert.equal(
      (await smuggledRes.json()).code,
      "TIKTOK_SERVER_VERIFICATION_FORBIDDEN_IN_REQUEST"
    );

    // 6. Client-supplied VERIFIED claim without a receipt is rejected (400)
    const noReceiptRes = await scoutHandlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify(
          validManualObservationInput({
            observedAt: "2026-12-14T17:10:00.000Z",
            evidenceRef: "tiktok:manual-evidence:capture-20261214-verified-attempt",
            truthState: "VERIFIED",
            verificationEvidenceRef: evidenceRef,
          })
        ),
      })
    );
    assert.equal(noReceiptRes.status, 400);
    assert.equal(
      (await noReceiptRes.json()).code,
      "TIKTOK_VERIFICATION_EVIDENCE_REQUIRED"
    );

    // 7. Authorized receipt issuance succeeds (201), binds product key + evidenceRef + serverValidated + actor
    const issueRes = await verifyHandlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify({
          productId: "1729403920192837465",
          verificationEvidenceRef: evidenceRef,
        }),
      })
    );
    assert.equal(issueRes.status, 201);
    const issueJson = await issueRes.json();
    assert.equal(issueJson.receipt.subjectId, productKey);
    assert.equal(issueJson.receipt.status, "VERIFIED");
    assert.equal(issueJson.receipt.actor, "recovery-admin-token");
    assert.equal(issueJson.receipt.details.serverValidated, true);
    assert.equal(issueJson.receipt.details.verificationEvidenceRef, evidenceRef);

    // 8. Mismatched product key or mismatched evidenceRef returns null from receipt resolver
    assert.equal(
      resolveAttestationFromReceiptRowsForTests(receiptStore.rows, {
        canonicalProductKey: "tiktok:product:999999999999",
        verificationEvidenceRef: evidenceRef,
      }),
      null
    );
    assert.equal(
      resolveAttestationFromReceiptRowsForTests(receiptStore.rows, {
        canonicalProductKey: productKey,
        verificationEvidenceRef: "watchtower-audit:tiktok:other-ref",
      }),
      null
    );

    // 9. Scout ingestion with issued receipt promotes to VERIFIED
    const verifiedRes = await scoutHandlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify(
          validManualObservationInput({
            observedAt: "2026-12-14T17:15:00.000Z",
            evidenceRef: "tiktok:manual-evidence:capture-20261214-verified-ok",
            truthState: "VERIFIED",
            verificationEvidenceRef: evidenceRef,
          })
        ),
      })
    );
    assert.equal(verifiedRes.status, 201);
    const verifiedJson = await verifiedRes.json();
    assert.equal(verifiedJson.watchtower.signal.truthState, "VERIFIED");

    // 10. Revoking receipt appends REVOKED row; resolver returns null and re-issuance is blocked (409)
    const revokeRes = await verifyHandlers.DELETE(
      new NextRequest("http://localhost:3000/api/admin/tiktok/verify", {
        method: "DELETE",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify({
          productId: "1729403920192837465",
          verificationEvidenceRef: evidenceRef,
          reason: "Audit check invalidated capture",
        }),
      })
    );
    assert.equal(revokeRes.status, 200);
    assert.equal(
      resolveAttestationFromReceiptRowsForTests(receiptStore.rows, {
        canonicalProductKey: productKey,
        verificationEvidenceRef: evidenceRef,
      }),
      null
    );

    const reissueRes = await verifyHandlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify({
          productId: "1729403920192837465",
          verificationEvidenceRef: evidenceRef,
        }),
      })
    );
    assert.equal(reissueRes.status, 409);
    assert.equal(
      (await reissueRes.json()).code,
      "TIKTOK_VERIFICATION_RECEIPT_REVOKED"
    );

    // 11. Receipt lookup unavailable fails closed with 503 TIKTOK_VERIFICATION_LOOKUP_UNAVAILABLE
    const unavailableScout = createTikTokScoutRouteHandlers({
      now: () => FIXED_NOW,
      store,
      verifyServerEvidence: async () => {
        throw new Error("PG_RECEIPT_STORE_DOWN");
      },
    });
    const lookupFailRes = await unavailableScout.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify(
          validManualObservationInput({
            observedAt: "2026-12-14T17:20:00.000Z",
            evidenceRef: "tiktok:manual-evidence:capture-20261214-lookup-fail",
            truthState: "VERIFIED",
            verificationEvidenceRef: evidenceRef,
          })
        ),
      })
    );
    assert.equal(lookupFailRes.status, 503);
    assert.equal(
      (await lookupFailRes.json()).code,
      "TIKTOK_VERIFICATION_LOOKUP_UNAVAILABLE"
    );
  } finally {
    if (prevAdminToken === undefined) {
      delete process.env.NORVANA_ADMIN_API_TOKEN;
    } else {
      process.env.NORVANA_ADMIN_API_TOKEN = prevAdminToken;
    }
  }
});

test("URL policy consistency: adapter and signal-policy consistently handle passwd, private, and deviceId params", () => {
  const cleaned = normalizeTikTokProductUrl(
    "https://shop.tiktok.com/view/product/1729403920192837465?passwd=abc&private=1&deviceId=dev123&variant=black"
  );
  assert.equal(
    cleaned,
    "https://shop.tiktok.com/view/product/1729403920192837465?variant=black"
  );

  const obs = normalizeTikTokObservation(validManualObservationInput(), {
    now: FIXED_NOW,
  });
  const baseSignal = buildTikTokWatchtowerSignalInput(
    obs,
    scoreTikTokObservation(obs, { now: FIXED_NOW })
  );

  for (const param of ["passwd=abc", "private=1", "deviceId=dev123"]) {
    assert.throws(
      () =>
        parseWatchtowerSignal(
          {
            ...baseSignal,
            publicPayload: {
              ...(baseSignal.publicPayload as Record<string, unknown>),
              productUrl: `https://shop.tiktok.com/view/product/1729403920192837465?${param}`,
            },
          },
          FIXED_NOW
        ),
      /WATCHTOWER_SIGNAL_PUBLIC_PAYLOAD_VALUE_INVALID/
    );
  }
});

test("trust-boundary hardening: arbitrary attestation minting is removed and test resolver is blocked outside test context", () => {
  // 1. Adapter no longer exports createServerVerificationAttestationFromReceipt
  assert.equal(
    "createServerVerificationAttestationFromReceipt" in tiktokAdapterModule,
    false
  );

  // 2. Test-only receipt resolver throws outside explicit test context
  const originalNodeEnv = process.env.NODE_ENV;
  const originalOptIn = process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS;
  try {
    for (const ctx of [
      { nodeEnv: "production", optIn: "1" },
      { nodeEnv: "development", optIn: "1" },
      { nodeEnv: "test", optIn: undefined },
    ]) {
      mutableProcessEnv.NODE_ENV = ctx.nodeEnv;
      if (ctx.optIn === undefined) {
        delete process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS;
      } else {
        process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS = ctx.optIn;
      }

      assert.throws(
        () =>
          resolveAttestationFromReceiptRowsForTests(
            [
              {
                id: 1,
                actionType: "TIKTOK_OBSERVATION_VERIFICATION",
                subjectType: "PRODUCT",
                subjectId: "tiktok:product:1729403920192837465",
                status: "VERIFIED",
                actor: "fabricated",
                details: {
                  canonicalProductKey: "tiktok:product:1729403920192837465",
                  verificationEvidenceRef: "watchtower-audit:tiktok:fab-1",
                  serverValidated: true,
                  revoked: false,
                },
                createdAt: FIXED_NOW,
              },
            ],
            {
              canonicalProductKey: "tiktok:product:1729403920192837465",
              verificationEvidenceRef: "watchtower-audit:tiktok:fab-1",
            }
          ),
        /WATCHTOWER_TEST_OVERRIDES_FORBIDDEN_OUTSIDE_EXPLICIT_TEST_CONTEXT/
      );
    }
  } finally {
    if (originalNodeEnv === undefined) {
      delete mutableProcessEnv.NODE_ENV;
    } else {
      mutableProcessEnv.NODE_ENV = originalNodeEnv;
    }
    if (originalOptIn === undefined) {
      delete process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS;
    } else {
      process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS = originalOptIn;
    }
  }
});

test("trust-boundary hardening: revocation remains effective even when 30+ newer unrelated receipts exist for the same product", async () => {
  const prevAdminToken = process.env.NORVANA_ADMIN_API_TOKEN;
  const TEST_TOKEN = "norvana-revocation-depth-token-123456";
  process.env.NORVANA_ADMIN_API_TOKEN = TEST_TOKEN;

  try {
    const store = createAppendOnlyMemoryWatchtowerStore();
    const receiptStore = createMemoryVerificationReceiptStore();

    const scoutHandlers = createTikTokScoutRouteHandlers({
      now: () => FIXED_NOW,
      store,
      verifyServerEvidence: async ({
        canonicalProductKey,
        verificationEvidenceRef,
      }) => {
        const latest =
          await receiptStore.findLatestProductVerificationReceipt(
            canonicalProductKey,
            verificationEvidenceRef
          );
        return resolveAttestationFromReceiptRowsForTests(
          latest ? [latest] : [],
          {
            canonicalProductKey,
            verificationEvidenceRef,
          }
        );
      },
    });

    const verifyHandlers = createTikTokVerificationRouteHandlers({
      now: () => FIXED_NOW,
      store,
      receiptStore,
    });

    // 1. Ingest initial OBSERVED signal
    const obsRes = await scoutHandlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify(validManualObservationInput()),
      })
    );
    assert.equal(obsRes.status, 201);

    const revokedRef = "watchtower-audit:tiktok:old-revoked-ref";
    const productKey = "tiktok:product:1729403920192837465";

    // 2. Issue and then revoke revokedRef
    const issueRes = await verifyHandlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify({
          productId: "1729403920192837465",
          verificationEvidenceRef: revokedRef,
        }),
      })
    );
    assert.equal(issueRes.status, 201);

    const delRes = await verifyHandlers.DELETE(
      new NextRequest("http://localhost:3000/api/admin/tiktok/verify", {
        method: "DELETE",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify({
          productId: "1729403920192837465",
          verificationEvidenceRef: revokedRef,
          reason: "Superseded and revoked",
        }),
      })
    );
    assert.equal(delRes.status, 200);

    // 3. Insert 30 newer unrelated VERIFIED receipts for the SAME product (past any 25-row limit)
    for (let i = 1; i <= 30; i += 1) {
      const otherRes = await verifyHandlers.POST(
        new NextRequest("http://localhost:3000/api/admin/tiktok/verify", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-norvana-admin-token": TEST_TOKEN,
          },
          body: JSON.stringify({
            productId: "1729403920192837465",
            verificationEvidenceRef: `watchtower-audit:tiktok:unrelated-${i}`,
          }),
        })
      );
      assert.equal(otherRes.status, 201);
    }

    // 4. Targeted lookup still finds the REVOKED receipt and blocks acceptance & re-issuance
    const latestRevoked =
      await receiptStore.findLatestProductVerificationReceipt(
        productKey,
        revokedRef
      );
    assert.equal(latestRevoked?.status, "REVOKED");
    assert.equal(
      resolveAttestationFromReceiptRowsForTests(receiptStore.rows, {
        canonicalProductKey: productKey,
        verificationEvidenceRef: revokedRef,
      }),
      null
    );

    const retryScout = await scoutHandlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/scout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify(
          validManualObservationInput({
            observedAt: "2026-12-14T17:25:00.000Z",
            evidenceRef: "tiktok:manual-evidence:capture-20261214-revoked-old",
            truthState: "VERIFIED",
            verificationEvidenceRef: revokedRef,
          })
        ),
      })
    );
    assert.equal(retryScout.status, 400);
    assert.equal(
      (await retryScout.json()).code,
      "TIKTOK_VERIFICATION_EVIDENCE_REQUIRED"
    );

    const reissueRes = await verifyHandlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": TEST_TOKEN,
        },
        body: JSON.stringify({
          productId: "1729403920192837465",
          verificationEvidenceRef: revokedRef,
        }),
      })
    );
    assert.equal(reissueRes.status, 409);
    assert.equal(
      (await reissueRes.json()).code,
      "TIKTOK_VERIFICATION_RECEIPT_REVOKED"
    );
  } finally {
    if (prevAdminToken === undefined) {
      delete process.env.NORVANA_ADMIN_API_TOKEN;
    } else {
      process.env.NORVANA_ADMIN_API_TOKEN = prevAdminToken;
    }
  }
});

test("trust-boundary hardening: audit actor attribution records exact auth mechanism that succeeded", async () => {
  const prevAdminToken = process.env.NORVANA_ADMIN_API_TOKEN;
  const VALID_TOKEN = "norvana-actor-test-token-123456";
  process.env.NORVANA_ADMIN_API_TOKEN = VALID_TOKEN;

  try {
    // 1. Valid token authentication -> recovery-admin-token
    const tokenAuth = await authenticateCurrentRecoveryAdmin(
      new NextRequest("http://localhost:3000/api/admin/tiktok/verify", {
        method: "POST",
        headers: { "x-norvana-admin-token": VALID_TOKEN },
      }),
      { hasValidSession: async () => false }
    );
    assert.equal(tokenAuth.ok, true);
    if (tokenAuth.ok) {
      assert.equal(tokenAuth.actor, "recovery-admin-token");
    }

    // 2. Valid owner-session authentication with same-origin -> owner-session
    const sessionAuth = await authenticateCurrentRecoveryAdmin(
      new NextRequest("http://localhost:3000/api/admin/tiktok/verify", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "sec-fetch-site": "same-origin",
        },
      }),
      { hasValidSession: async () => true }
    );
    assert.equal(sessionAuth.ok, true);
    if (sessionAuth.ok) {
      assert.equal(sessionAuth.actor, "owner-session");
    }

    // 3. Invalid token + valid owner-session fallback -> MUST record owner-session (never recovery-admin-token)
    const fallbackAuth = await authenticateCurrentRecoveryAdmin(
      new NextRequest("http://localhost:3000/api/admin/tiktok/verify", {
        method: "POST",
        headers: {
          "x-norvana-admin-token": "wrong-invalid-token",
          origin: "http://localhost:3000",
          "sec-fetch-site": "same-origin",
        },
      }),
      { hasValidSession: async () => true }
    );
    assert.equal(fallbackAuth.ok, true);
    if (fallbackAuth.ok) {
      assert.equal(fallbackAuth.actor, "owner-session");
    }

    // 4. Unauthorized request -> 401
    const unauth = await authenticateCurrentRecoveryAdmin(
      new NextRequest("http://localhost:3000/api/admin/tiktok/verify", {
        method: "POST",
        headers: { "x-norvana-admin-token": "wrong-invalid-token" },
      }),
      { hasValidSession: async () => false }
    );
    assert.equal(unauth.ok, false);
    if (!unauth.ok) {
      assert.equal(unauth.response.status, 401);
    }

    // 5. End-to-end receipt issuance records owner-session when invalid token falls back to session
    const store = createAppendOnlyMemoryWatchtowerStore();
    const receiptStore = createMemoryVerificationReceiptStore();
    const obs = normalizeTikTokObservation(validManualObservationInput(), {
      now: FIXED_NOW,
    });
    await ingestWatchtowerSignal(
      buildTikTokWatchtowerSignalInput(
        obs,
        scoreTikTokObservation(obs, { now: FIXED_NOW })
      ),
      { now: FIXED_NOW, store }
    );

    const verifyHandlers = createTikTokVerificationRouteHandlers({
      now: () => FIXED_NOW,
      store,
      receiptStore,
      authenticateAdminWrite: (req) =>
        authenticateCurrentRecoveryAdmin(req, {
          hasValidSession: async () => true,
        }),
    });

    const res = await verifyHandlers.POST(
      new NextRequest("http://localhost:3000/api/admin/tiktok/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-norvana-admin-token": "wrong-invalid-token",
          origin: "http://localhost:3000",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({
          productId: "1729403920192837465",
          verificationEvidenceRef: "watchtower-audit:tiktok:session-fallback",
        }),
      })
    );
    assert.equal(res.status, 201);
    const json = await res.json();
    assert.equal(json.receipt.actor, "owner-session");
  } finally {
    if (prevAdminToken === undefined) {
      delete process.env.NORVANA_ADMIN_API_TOKEN;
    } else {
      process.env.NORVANA_ADMIN_API_TOKEN = prevAdminToken;
    }
  }
});
