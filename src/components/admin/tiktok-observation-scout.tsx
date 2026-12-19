"use client";

import { useState } from "react";
import type {
  NormalizedTikTokEconomics,
  NormalizedTikTokMetric,
  NormalizedTikTokObservation,
  TikTokConnectionState,
  TikTokDataAccessReport,
  TikTokObservationScore,
} from "@/lib/commerce/tiktok-observation-adapter";
import type { PublicTikTokWatchtowerSignalSummary } from "@/lib/watchtower/tiktok-scout-service";

type MetricEntryMode = "MISSING" | "VALUE" | "UNAVAILABLE" | "UNVERIFIED";

type MetricDraft = {
  mode: MetricEntryMode;
  rawValue: string;
};

type SubmissionOutcome = {
  ok: true;
  persisted: true;
  observation: NormalizedTikTokObservation;
  scoring: TikTokObservationScore;
  economics: NormalizedTikTokEconomics;
  watchtower: {
    signal: {
      id: number;
      signalKey: string;
      signalType: string;
      subjectType: string;
      subjectKey: string;
      truthState: string;
      sourceKind: string;
      evidenceRef: string;
      observedAt: string;
      expiresAt: string;
      payloadDigest: string;
    };
    inserted: boolean;
    idempotentReplay: boolean;
    projection: Record<string, unknown>;
  };
};

type RejectionRecord = {
  recordedAt: string;
  httpStatus: number;
  productLabel: string;
  code: string;
  error: string;
  reasons: string[];
  persisted: boolean;
  partialObservation?: NormalizedTikTokObservation;
  partialScoring?: TikTokObservationScore;
};

function badgeClassForConnectionState(state: TikTokConnectionState): string {
  switch (state) {
    case "LIVE_AUTHORIZED_SOURCE":
      return "border-emerald-300/25 bg-emerald-300/10 text-emerald-100";
    case "MANUAL_EVIDENCE":
      return "border-indigo-300/25 bg-indigo-300/10 text-indigo-100";
    case "NOT_VERIFIED":
      return "border-amber-300/25 bg-amber-300/10 text-amber-100";
    case "UNAVAILABLE":
    case "NOT_CONNECTED":
    default:
      return "border-rose-300/25 bg-rose-300/10 text-rose-100";
  }
}

function badgeClassForTruthState(state: string): string {
  if (state === "VERIFIED") {
    return "border-emerald-300/25 bg-emerald-300/10 text-emerald-100";
  }
  if (state === "CONFLICT") {
    return "border-rose-300/25 bg-rose-300/10 text-rose-100";
  }
  return "border-amber-300/25 bg-amber-300/10 text-amber-100";
}

function formatCents(cents: number | null | undefined, currency = "USD"): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) {
    return "Unknown (not zero)";
  }
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
  }).format(cents / 100);
}

function serializeMetricDraft(draft: MetricDraft): unknown {
  if (draft.mode === "MISSING") return undefined;
  if (draft.mode === "UNAVAILABLE") return { state: "UNAVAILABLE" };
  if (draft.mode === "UNVERIFIED") {
    const trimmed = draft.rawValue.trim();
    return trimmed === ""
      ? { state: "UNVERIFIED" }
      : { state: "UNVERIFIED", value: Number(trimmed) };
  }
  const trimmed = draft.rawValue.trim();
  if (trimmed === "") return undefined;
  return Number(trimmed);
}

function centsInputToInteger(text: string): number | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return Number.NaN;
  return Math.round(parsed * 100);
}

export function TikTokObservationScout({
  initialDataAccess,
  initialSignals,
  persistenceInitialized,
}: {
  initialDataAccess: TikTokDataAccessReport;
  initialSignals: PublicTikTokWatchtowerSignalSummary[];
  persistenceInitialized: boolean;
}) {
  const [dataAccess, setDataAccess] =
    useState<TikTokDataAccessReport>(initialDataAccess);
  const [recentSignals, setRecentSignals] =
    useState<PublicTikTokWatchtowerSignalSummary[]>(initialSignals);
  const [dbAvailable, setDbAvailable] = useState<boolean>(
    persistenceInitialized
  );

  const [sourceType, setSourceType] = useState<
    "MANUAL_EVIDENCE" | "OFFICIAL_TIKTOK_API" | "AUTHORIZED_PARTNER_FEED"
  >(
    initialDataAccess.liveRetrievalAvailable
      ? "OFFICIAL_TIKTOK_API"
      : "MANUAL_EVIDENCE"
  );
  const [sourceIdentity, setSourceIdentity] = useState(
    "operator:tiktok-manual-desk"
  );
  const [productId, setProductId] = useState("");
  const [productName, setProductName] = useState("");
  const [productUrl, setProductUrl] = useState("");
  const [productCategory, setProductCategory] = useState("");
  const [priceDollars, setPriceDollars] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [observedAt, setObservedAt] = useState(() =>
    new Date(Date.now() - 60_000).toISOString()
  );
  const [evidenceRef, setEvidenceRef] = useState("");
  const [verificationEvidenceRef, setVerificationEvidenceRef] = useState("");
  const [independentVerified, setIndependentVerified] = useState(false);
  const [operatorCaptureNote, setOperatorCaptureNote] = useState("");
  const [explicitSignalKey, setExplicitSignalKey] = useState("");

  // Demand & engagement metrics with explicit 5-state representation
  const [unitsSold, setUnitsSold] = useState<MetricDraft>({
    mode: "MISSING",
    rawValue: "",
  });
  const [orderVelocityPerDay, setOrderVelocityPerDay] = useState<MetricDraft>({
    mode: "MISSING",
    rawValue: "",
  });
  const [activeCreatorCount, setActiveCreatorCount] = useState<MetricDraft>({
    mode: "MISSING",
    rawValue: "",
  });
  const [trendIndex, setTrendIndex] = useState<MetricDraft>({
    mode: "MISSING",
    rawValue: "",
  });
  const [viewCount, setViewCount] = useState<MetricDraft>({
    mode: "MISSING",
    rawValue: "",
  });
  const [likeCount, setLikeCount] = useState<MetricDraft>({
    mode: "MISSING",
    rawValue: "",
  });
  const [shareCount, setShareCount] = useState<MetricDraft>({
    mode: "UNAVAILABLE",
    rawValue: "",
  });
  const [saveCount, setSaveCount] = useState<MetricDraft>({
    mode: "MISSING",
    rawValue: "",
  });

  // Economics (kept blank/unknown unless explicitly known)
  const [commerceLane, setCommerceLane] = useState<
    "UNSPECIFIED" | "AFFILIATE_CANDIDATE" | "SUPPLIER_CANDIDATE"
  >("UNSPECIFIED");
  const [commissionDollars, setCommissionDollars] = useState("");
  const [commissionVerified, setCommissionVerified] = useState(false);
  const [commissionEvidenceRef, setCommissionEvidenceRef] = useState("");
  const [productCostDollars, setProductCostDollars] = useState("");
  const [fulfillmentCostDollars, setFulfillmentCostDollars] = useState("");
  const [feeReserveDollars, setFeeReserveDollars] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [latestOutcome, setLatestOutcome] = useState<SubmissionOutcome | null>(
    null
  );
  const [lastPayloadSubmitted, setLastPayloadSubmitted] = useState<
    Record<string, unknown> | null
  >(null);
  const [rejectedHistory, setRejectedHistory] = useState<RejectionRecord[]>([]);

  async function refreshPersistedSignals() {
    try {
      const response = await fetch("/api/admin/tiktok/scout?limit=15", {
        cache: "no-store",
      });
      if (!response.ok) return;
      const payload = await response.json();
      if (payload.dataAccess) setDataAccess(payload.dataAccess);
      setDbAvailable(Boolean(payload.persistenceAvailable));
      if (Array.isArray(payload.signals)) {
        setRecentSignals(payload.signals);
      }
    } catch {
      // Keep existing displayed state without inventing success.
    }
  }

  function buildPayloadFromForm(): Record<string, unknown> {
    const demandMetrics: Record<string, unknown> = {};
    const engagementMetrics: Record<string, unknown> = {};

    const unitsVal = serializeMetricDraft(unitsSold);
    if (unitsVal !== undefined) demandMetrics.unitsSold = unitsVal;
    const velocityVal = serializeMetricDraft(orderVelocityPerDay);
    if (velocityVal !== undefined)
      demandMetrics.orderVelocityPerDay = velocityVal;
    const creatorsVal = serializeMetricDraft(activeCreatorCount);
    if (creatorsVal !== undefined)
      demandMetrics.activeCreatorCount = creatorsVal;
    const trendVal = serializeMetricDraft(trendIndex);
    if (trendVal !== undefined) demandMetrics.trendIndex = trendVal;

    const viewsVal = serializeMetricDraft(viewCount);
    if (viewsVal !== undefined) engagementMetrics.viewCount = viewsVal;
    const likesVal = serializeMetricDraft(likeCount);
    if (likesVal !== undefined) engagementMetrics.likeCount = likesVal;
    const sharesVal = serializeMetricDraft(shareCount);
    if (sharesVal !== undefined) engagementMetrics.shareCount = sharesVal;
    const savesVal = serializeMetricDraft(saveCount);
    if (savesVal !== undefined) engagementMetrics.saveCount = savesVal;

    const economics: Record<string, unknown> = {
      commerceLane,
    };
    const commCents = centsInputToInteger(commissionDollars);
    if (commCents !== undefined)
      economics.verifiedAffiliateCommissionCents = commCents;
    if (commissionVerified) economics.commissionVerified = true;
    if (commissionEvidenceRef.trim())
      economics.commissionEvidenceRef = commissionEvidenceRef.trim();

    const prodCostCents = centsInputToInteger(productCostDollars);
    if (prodCostCents !== undefined)
      economics.estimatedProductCostCents = prodCostCents;
    const fulfillCents = centsInputToInteger(fulfillmentCostDollars);
    if (fulfillCents !== undefined)
      economics.estimatedFulfillmentCostCents = fulfillCents;
    const feeCents = centsInputToInteger(feeReserveDollars);
    if (feeCents !== undefined) economics.estimatedFeeReserveCents = feeCents;

    const payload: Record<string, unknown> = {
      providerIdentity: "tiktok",
      sourceType,
      sourceIdentity: sourceIdentity.trim(),
      productId: productId.trim(),
      productName: productName.trim(),
      productUrl: productUrl.trim(),
      productCategory: productCategory.trim() || undefined,
      price: priceDollars.trim(),
      currency: currency.trim(),
      observedAt: observedAt.trim(),
      evidenceRef: evidenceRef.trim(),
      verificationEvidenceRef: verificationEvidenceRef.trim() || undefined,
      truthState: independentVerified ? "VERIFIED" : undefined,
      operatorCaptureNote: operatorCaptureNote.trim() || undefined,
      demandMetrics,
      engagementMetrics,
      economics,
    };

    if (explicitSignalKey.trim()) {
      payload.signalKey = explicitSignalKey.trim();
    }

    return payload;
  }

  async function submitPayload(payload: Record<string, unknown>) {
    if (submitting) return;
    setSubmitting(true);
    try {
      const response = await fetch("/api/admin/tiktok/scout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await response.json().catch(() => ({
        code: "TIKTOK_UNREADABLE_RESPONSE",
        error: "Server returned an unreadable response.",
      }));

      if (body.dataAccess) {
        setDataAccess(body.dataAccess);
      }

      if (!response.ok || !body.ok) {
        const record: RejectionRecord = {
          recordedAt: new Date().toISOString(),
          httpStatus: response.status,
          productLabel:
            String(payload.productName || payload.productId || "Unnamed observation"),
          code: String(body.code || `HTTP_${response.status}`),
          error: String(body.error || "Observation rejected."),
          reasons: Array.isArray(body.reasons)
            ? body.reasons.map(String)
            : [String(body.error || "Observation rejected.")],
          persisted: false,
          partialObservation: body.observation,
          partialScoring: body.scoring,
        };
        setRejectedHistory((prev) => [record, ...prev].slice(0, 10));
        return;
      }

      setLastPayloadSubmitted(payload);
      setLatestOutcome({
        ok: true,
        persisted: true,
        observation: body.observation,
        scoring: body.scoring,
        economics: body.economics,
        watchtower: body.watchtower,
      });
      await refreshPersistedSignals();
    } catch (err) {
      setRejectedHistory((prev) =>
        [
          {
            recordedAt: new Date().toISOString(),
            httpStatus: 0,
            productLabel: String(
              payload.productName || payload.productId || "Unnamed observation"
            ),
            code: "NETWORK_UNAVAILABLE",
            error:
              err instanceof Error
                ? err.message
                : "Could not reach TikTok observation endpoint.",
            reasons: ["Network request failed; no signal was persisted."],
            persisted: false,
          },
          ...prev,
        ].slice(0, 10)
      );
    } finally {
      setSubmitting(false);
    }
  }

  function renderMetricEditor(
    label: string,
    draft: MetricDraft,
    setDraft: (next: MetricDraft) => void,
    placeholder: string
  ) {
    return (
      <div className="rounded-xl border border-white/10 bg-black/25 p-3">
        <label className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-white/55">
          {label}
        </label>
        <div className="mt-2 flex gap-2">
          <select
            aria-label={`${label} availability state`}
            value={draft.mode}
            onChange={(e) =>
              setDraft({
                ...draft,
                mode: e.target.value as MetricEntryMode,
              })
            }
            className="rounded-lg border border-white/15 bg-[#191b18] px-2 py-1.5 text-xs text-white"
          >
            <option value="MISSING">MISSING</option>
            <option value="VALUE">REPORTED (0 or +)</option>
            <option value="UNAVAILABLE">UNAVAILABLE</option>
            <option value="UNVERIFIED">UNVERIFIED</option>
          </select>
          {(draft.mode === "VALUE" || draft.mode === "UNVERIFIED") && (
            <input
              type="number"
              min="0"
              step="any"
              value={draft.rawValue}
              onChange={(e) =>
                setDraft({ ...draft, rawValue: e.target.value })
              }
              placeholder={placeholder}
              className="w-full rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5 text-xs text-white"
            />
          )}
        </div>
      </div>
    );
  }

  function renderNormalizedMetrics(obs: NormalizedTikTokObservation) {
    const entries: Array<[string, NormalizedTikTokMetric]> = [
      ...Object.entries(obs.demandMetrics),
      ...Object.entries(obs.engagementMetrics),
    ];
    const available = entries.filter(
      ([, m]) =>
        m.state === "REPORTED_POSITIVE" ||
        m.state === "REPORTED_ZERO" ||
        m.state === "UNVERIFIED"
    );
    const absent = entries.filter(
      ([, m]) => m.state === "MISSING" || m.state === "UNAVAILABLE"
    );

    return (
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <div className="rounded-xl border border-white/10 bg-black/25 p-3.5">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-emerald-200">
            Available / reported metrics ({available.length})
          </p>
          {available.length > 0 ? (
            <ul className="mt-2 space-y-1.5 text-xs text-white/75">
              {available.map(([key, m]) => (
                <li key={key} className="flex items-center justify-between gap-2">
                  <span className="font-mono text-white/60">{key}</span>
                  <span>
                    <strong>
                      {m.value === null ? "No value" : String(m.value)}
                    </strong>{" "}
                    <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] uppercase text-white/65">
                      {m.state} · {m.verificationState}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-xs text-white/40">
              No positive, explicit-zero, or unverified metrics were reported.
            </p>
          )}
        </div>

        <div className="rounded-xl border border-white/10 bg-black/25 p-3.5">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-amber-200">
            Missing &amp; unavailable metrics ({absent.length})
          </p>
          {absent.length > 0 ? (
            <ul className="mt-2 space-y-1.5 text-xs text-white/65">
              {absent.map(([key, m]) => (
                <li key={key} className="flex items-center justify-between gap-2">
                  <span className="font-mono text-white/55">{key}</span>
                  <span className="rounded border border-amber-300/20 bg-amber-300/[0.06] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-100">
                    {m.state} (never 0)
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-xs text-white/40">
              All tracked metrics were explicitly reported.
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <section
      id="tiktok-observation-scout"
      className="mt-8 rounded-[2rem] border border-indigo-300/20 bg-indigo-300/[0.035] p-6 md:p-8"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-indigo-200">
            Demand scouting · TikTok → Watchtower Signal Bus
          </p>
          <h2 className="mt-2 font-display text-3xl font-black">
            TikTok Product Observation Desk
          </h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-white/55">
            Capture evidence-backed TikTok product demand signals into Watchtower{" "}
            <code className="text-indigo-200">DEMAND_OBSERVATION</code> without
            inventing unit economics, faking live API connectivity, or granting
            affiliate/storefront approval.
          </p>
        </div>
        <span
          className={
            "rounded-full border px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.14em] " +
            badgeClassForConnectionState(dataAccess.activeSourceMode)
          }
        >
          Active mode · {dataAccess.activeSourceMode}
        </span>
      </div>

      {/* Explicit 5-state authorization & connection truth board */}
      <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ["Official TikTok API", dataAccess.liveApiState],
          ["Partner Data Feed", dataAccess.partnerFeedState],
          ["TikTok Shop Integration", dataAccess.tiktokShopState],
          ["Manual Evidence Desk", dataAccess.manualWorkflowState],
        ].map(([label, state]) => (
          <div
            key={label}
            className="rounded-2xl border border-white/10 bg-black/25 p-4"
          >
            <p className="text-[10px] uppercase tracking-[0.14em] text-white/40">
              {label}
            </p>
            <span
              className={
                "mt-2 inline-flex rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] " +
                badgeClassForConnectionState(state as TikTokConnectionState)
              }
            >
              {state}
            </span>
          </div>
        ))}
      </div>

      <div className="mt-4 rounded-2xl border border-amber-300/20 bg-amber-300/[0.06] p-4 text-xs leading-5 text-amber-100/90">
        <p className="font-semibold">{dataAccess.summary}</p>
        <p className="mt-1 text-amber-100/70">
          Non-authorization boundary: A TikTok product observation never
          authorizes affiliate promotion, product import, product publication,
          storefront placement, external image display, customer alerts,
          purchases, or advertising spend.
        </p>
      </div>

      {/* Observation submission form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitPayload(buildPayloadFromForm());
        }}
        className="mt-6 rounded-2xl border border-white/10 bg-black/25 p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-display text-xl font-bold">
            Submit evidence-backed TikTok observation
          </h3>
          <button
            type="button"
            onClick={() =>
              setObservedAt(new Date(Date.now() - 30_000).toISOString())
            }
            className="rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-white/75"
          >
            Set timestamp to now
          </button>
        </div>

        <div className="mt-4 grid gap-3 md:grid-cols-3">
          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-white/55">
              Source type
            </label>
            <select
              aria-label="TikTok observation source type"
              value={sourceType}
              onChange={(e) =>
                setSourceType(
                  e.target.value as
                    | "MANUAL_EVIDENCE"
                    | "OFFICIAL_TIKTOK_API"
                    | "AUTHORIZED_PARTNER_FEED"
                )
              }
              className="mt-1.5 w-full rounded-xl border border-white/15 bg-[#191b18] px-3 py-2 text-xs text-white"
            >
              <option value="MANUAL_EVIDENCE">
                MANUAL_EVIDENCE (Available)
              </option>
              <option value="OFFICIAL_TIKTOK_API">
                OFFICIAL_TIKTOK_API ({dataAccess.liveApiState})
              </option>
              <option value="AUTHORIZED_PARTNER_FEED">
                AUTHORIZED_PARTNER_FEED ({dataAccess.partnerFeedState})
              </option>
            </select>
          </div>

          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-white/55">
              Source identity
            </label>
            <input
              type="text"
              required
              value={sourceIdentity}
              onChange={(e) => setSourceIdentity(e.target.value)}
              placeholder="operator:tiktok-manual-desk"
              className="mt-1.5 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
            />
          </div>

          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-white/55">
              TikTok Product ID
            </label>
            <input
              type="text"
              required
              value={productId}
              onChange={(e) => setProductId(e.target.value)}
              placeholder="1729403920192837465"
              className="mt-1.5 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
            />
          </div>

          <div className="md:col-span-2">
            <label className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-white/55">
              Product name
            </label>
            <input
              type="text"
              required
              value={productName}
              onChange={(e) => setProductName(e.target.value)}
              placeholder="Stainless Steel Magnetic Spice Rack Organizer"
              className="mt-1.5 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
            />
          </div>

          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-white/55">
              Category (optional)
            </label>
            <input
              type="text"
              value={productCategory}
              onChange={(e) => setProductCategory(e.target.value)}
              placeholder="Kitchen & Storage"
              className="mt-1.5 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
            />
          </div>

          <div className="md:col-span-2">
            <label className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-white/55">
              TikTok Product URL (HTTPS approved TikTok host)
            </label>
            <input
              type="url"
              required
              value={productUrl}
              onChange={(e) => setProductUrl(e.target.value)}
              placeholder="https://shop.tiktok.com/view/product/1729403920192837465"
              className="mt-1.5 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-white/55">
                Price
              </label>
              <input
                type="text"
                required
                value={priceDollars}
                onChange={(e) => setPriceDollars(e.target.value)}
                placeholder="28.50"
                className="mt-1.5 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-white/55">
                Currency
              </label>
              <input
                type="text"
                required
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                placeholder="USD"
                className="mt-1.5 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
              />
            </div>
          </div>

          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-white/55">
              Observed timestamp (ISO UTC)
            </label>
            <input
              type="text"
              required
              value={observedAt}
              onChange={(e) => setObservedAt(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
            />
          </div>

          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-white/55">
              Primary evidence reference
            </label>
            <input
              type="text"
              required
              value={evidenceRef}
              onChange={(e) => setEvidenceRef(e.target.value)}
              placeholder="tiktok:manual-evidence:capture-20261214-01"
              className="mt-1.5 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
            />
          </div>

          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-white/55">
              Independent verification ref (optional)
            </label>
            <input
              type="text"
              value={verificationEvidenceRef}
              onChange={(e) => setVerificationEvidenceRef(e.target.value)}
              placeholder="Leave blank unless independently corroborated"
              className="mt-1.5 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
            />
          </div>
        </div>

        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-white/55">
              Operator capture note (optional)
            </label>
            <input
              type="text"
              value={operatorCaptureNote}
              onChange={(e) => setOperatorCaptureNote(e.target.value)}
              placeholder="Captured directly from public TikTok listing; affiliate terms unknown"
              className="mt-1.5 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
            />
          </div>
          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-white/55">
              Explicit Signal Key override (optional, for replay/collision check)
            </label>
            <input
              type="text"
              value={explicitSignalKey}
              onChange={(e) => setExplicitSignalKey(e.target.value)}
              placeholder="Auto-derived deterministically when blank"
              className="mt-1.5 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
            />
          </div>
        </div>

        <label className="mt-3 inline-flex items-center gap-2 text-xs text-white/65">
          <input
            type="checkbox"
            checked={independentVerified}
            onChange={(e) => setIndependentVerified(e.target.checked)}
            className="h-4 w-4"
          />
          Request VERIFIED promotion (requires an existing server-validated
          Watchtower verification receipt for verificationEvidenceRef)
        </label>

        {/* Demand & Engagement Metrics */}
        <div className="mt-5 border-t border-white/10 pt-4">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-indigo-200">
            Demand &amp; Engagement Metrics (missing data stays missing — never
            converted to 0)
          </p>
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {renderMetricEditor(
              "Units sold",
              unitsSold,
              setUnitsSold,
              "e.g. 0 or 420"
            )}
            {renderMetricEditor(
              "Orders / day",
              orderVelocityPerDay,
              setOrderVelocityPerDay,
              "e.g. 18.5"
            )}
            {renderMetricEditor(
              "Active creators",
              activeCreatorCount,
              setActiveCreatorCount,
              "e.g. 12"
            )}
            {renderMetricEditor(
              "Trend index (0-100)",
              trendIndex,
              setTrendIndex,
              "e.g. 74"
            )}
            {renderMetricEditor(
              "Views",
              viewCount,
              setViewCount,
              "e.g. 85000"
            )}
            {renderMetricEditor(
              "Likes",
              likeCount,
              setLikeCount,
              "e.g. 4200"
            )}
            {renderMetricEditor(
              "Shares",
              shareCount,
              setShareCount,
              "e.g. 310"
            )}
            {renderMetricEditor(
              "Saves",
              saveCount,
              setSaveCount,
              "e.g. 690"
            )}
          </div>
        </div>

        {/* Economics Inputs */}
        <div className="mt-5 border-t border-white/10 pt-4">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-emerald-200">
            Known Economics Inputs (leave unknown fields blank — Watchtower
            never fabricates profit)
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <label className="block text-[10px] uppercase tracking-[0.12em] text-white/50">
                Candidate lane
              </label>
              <select
                aria-label="Economics candidate lane"
                value={commerceLane}
                onChange={(e) =>
                  setCommerceLane(
                    e.target.value as
                      | "UNSPECIFIED"
                      | "AFFILIATE_CANDIDATE"
                      | "SUPPLIER_CANDIDATE"
                  )
                }
                className="mt-1 w-full rounded-xl border border-white/15 bg-[#191b18] px-2.5 py-2 text-xs text-white"
              >
                <option value="UNSPECIFIED">UNSPECIFIED (Observation only)</option>
                <option value="AFFILIATE_CANDIDATE">AFFILIATE_CANDIDATE</option>
                <option value="SUPPLIER_CANDIDATE">SUPPLIER_CANDIDATE</option>
              </select>
            </div>
            <div>
              <label className="block text-[10px] uppercase tracking-[0.12em] text-white/50">
                Affiliate commission ($)
              </label>
              <input
                type="text"
                value={commissionDollars}
                onChange={(e) => setCommissionDollars(e.target.value)}
                placeholder="Unknown"
                className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-2.5 py-2 text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase tracking-[0.12em] text-white/50">
                Product cost ($)
              </label>
              <input
                type="text"
                value={productCostDollars}
                onChange={(e) => setProductCostDollars(e.target.value)}
                placeholder="Unknown"
                className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-2.5 py-2 text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase tracking-[0.12em] text-white/50">
                Fulfillment / ship ($)
              </label>
              <input
                type="text"
                value={fulfillmentCostDollars}
                onChange={(e) => setFulfillmentCostDollars(e.target.value)}
                placeholder="Unknown"
                className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-2.5 py-2 text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase tracking-[0.12em] text-white/50">
                Fee / return reserve ($)
              </label>
              <input
                type="text"
                value={feeReserveDollars}
                onChange={(e) => setFeeReserveDollars(e.target.value)}
                placeholder="Unknown"
                className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-2.5 py-2 text-xs text-white"
              />
            </div>
          </div>

          {commerceLane === "AFFILIATE_CANDIDATE" && (
            <div className="mt-3 flex flex-wrap items-center gap-4">
              <label className="inline-flex items-center gap-2 text-xs text-white/65">
                <input
                  type="checkbox"
                  checked={commissionVerified}
                  onChange={(e) => setCommissionVerified(e.target.checked)}
                />
                Commission verified by approved programme terms
              </label>
              <input
                type="text"
                value={commissionEvidenceRef}
                onChange={(e) => setCommissionEvidenceRef(e.target.value)}
                placeholder="Programme commission evidence reference"
                className="min-w-64 rounded-xl border border-white/15 bg-black/40 px-3 py-1.5 text-xs text-white"
              />
            </div>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={submitting}
            className="rounded-xl bg-indigo-500 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50"
          >
            {submitting
              ? "Validating & Ingesting…"
              : "Ingest TikTok Observation into Watchtower"}
          </button>
          {lastPayloadSubmitted ? (
            <button
              type="button"
              disabled={submitting}
              onClick={() => void submitPayload(lastPayloadSubmitted)}
              className="rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-xs font-semibold text-white/80 disabled:opacity-50"
            >
              Replay exact last observation (test idempotency)
            </button>
          ) : null}
        </div>
      </form>

      {/* Latest Normalized, Scored & Persisted Observation Result */}
      {latestOutcome ? (
        <article
          aria-label="Latest ingested TikTok observation"
          className="mt-6 rounded-2xl border border-emerald-300/20 bg-black/30 p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={
                    "rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] " +
                    badgeClassForTruthState(
                      latestOutcome.watchtower.signal.truthState
                    )
                  }
                >
                  Watchtower · {latestOutcome.watchtower.signal.truthState}
                </span>
                <span
                  className={
                    "rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] " +
                    badgeClassForConnectionState(
                      latestOutcome.observation.sourceAuthorizationState
                    )
                  }
                >
                  {latestOutcome.observation.sourceAuthorizationState}
                </span>
                <span className="rounded-full border border-indigo-300/25 bg-indigo-300/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-indigo-100">
                  {latestOutcome.watchtower.idempotentReplay
                    ? "IDEMPOTENT REPLAY (EXISTING SIGNAL PRESERVED)"
                    : "NEWLY INGESTED SIGNAL"}
                </span>
                <span className="rounded-full border border-amber-300/25 bg-amber-300/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-amber-100">
                  {latestOutcome.scoring.holdStatus} · NO AFFILIATE OR PUBLISH
                  APPROVAL
                </span>
              </div>

              <h3 className="mt-3 font-display text-2xl font-bold">
                {latestOutcome.observation.productName}
              </h3>
              <p className="mt-1 text-xs text-white/55">
                Identity:{" "}
                <code className="text-indigo-200">
                  {latestOutcome.observation.canonicalProductKey}
                </code>{" "}
                (external ID{" "}
                <code>{latestOutcome.observation.externalProductId}</code>) ·
                Category:{" "}
                {latestOutcome.observation.productCategory ||
                  "Not supplied (kept null)"}
              </p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-3 text-right">
              <p className="text-[10px] uppercase tracking-[0.14em] text-white/40">
                Explainable score
              </p>
              <p className="mt-1 font-display text-3xl font-black text-white">
                {latestOutcome.scoring.overallScore}
                <span className="text-sm font-normal text-white/45">/100</span>
              </p>
              <p className="text-[11px] text-white/55">
                {latestOutcome.scoring.confidenceScore}% confidence ·{" "}
                {latestOutcome.scoring.completenessPct}% completeness
              </p>
            </div>
          </div>

          {/* Image rights guard + Source & Evidence metadata */}
          <div className="mt-4 grid gap-3 md:grid-cols-3">
            <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 text-xs">
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-white/40">
                Source &amp; Product URL
              </p>
              <p className="mt-1.5 text-white/80">
                {latestOutcome.observation.sourceType} (
                <code>{latestOutcome.observation.sourceIdentity}</code>)
              </p>
              <a
                href={latestOutcome.observation.productUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-1.5 inline-block break-all text-indigo-200 underline"
              >
                {latestOutcome.observation.productUrl} ↗
              </a>
              <p className="mt-1.5 text-[11px] text-white/40">
                Image withheld: TikTok product imagery has no established
                storefront display rights.
              </p>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 text-xs">
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-white/40">
                Evidence &amp; Freshness
              </p>
              <p className="mt-1.5 break-all text-white/80">
                Ref: <code>{latestOutcome.observation.evidenceRef}</code>
              </p>
              <p className="mt-1 text-white/60">
                Quality: {latestOutcome.observation.evidenceQuality}
              </p>
              <p className="mt-1 text-white/60">
                Observed: {latestOutcome.observation.observedAt} (
                <strong>{latestOutcome.scoring.freshnessState}</strong> ·{" "}
                {latestOutcome.scoring.ageHours}h old)
              </p>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 text-xs">
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-white/40">
                Watchtower Signal Bus Receipt
              </p>
              <p className="mt-1.5 break-all text-white/80">
                Key: <code>{latestOutcome.watchtower.signal.signalKey}</code>
              </p>
              <p className="mt-1 break-all text-white/55">
                Digest:{" "}
                <code>
                  {latestOutcome.watchtower.signal.payloadDigest.slice(0, 20)}…
                </code>
              </p>
              <p className="mt-1 text-emerald-200/85">
                Customer alert projection:{" "}
                {String(
                  latestOutcome.watchtower.projection.projection ||
                    "NO_CUSTOMER_ALERT"
                )}{" "}
                (queued: {String(latestOutcome.watchtower.projection.queued ?? 0)}
                )
              </p>
            </div>
          </div>

          {renderNormalizedMetrics(latestOutcome.observation)}

          {/* Economics completeness */}
          <div className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/[0.05] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-amber-100">
                Economics Completeness · {latestOutcome.economics.economicsState}
              </p>
              <span className="text-xs text-white/75">
                Observed price:{" "}
                <strong>
                  {formatCents(
                    latestOutcome.economics.salePriceCents,
                    latestOutcome.economics.currency
                  )}
                </strong>
              </span>
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5 text-xs">
              <div className="rounded-lg bg-black/30 p-2.5">
                <p className="text-[10px] text-white/45">Affiliate commission</p>
                <p className="mt-1 font-semibold text-white/80">
                  {formatCents(
                    latestOutcome.economics.verifiedAffiliateCommissionCents,
                    latestOutcome.economics.currency
                  )}
                </p>
              </div>
              <div className="rounded-lg bg-black/30 p-2.5">
                <p className="text-[10px] text-white/45">Estimated product cost</p>
                <p className="mt-1 font-semibold text-white/80">
                  {formatCents(
                    latestOutcome.economics.estimatedProductCostCents,
                    latestOutcome.economics.currency
                  )}
                </p>
              </div>
              <div className="rounded-lg bg-black/30 p-2.5">
                <p className="text-[10px] text-white/45">Estimated fulfillment</p>
                <p className="mt-1 font-semibold text-white/80">
                  {formatCents(
                    latestOutcome.economics.estimatedFulfillmentCostCents,
                    latestOutcome.economics.currency
                  )}
                </p>
              </div>
              <div className="rounded-lg bg-black/30 p-2.5">
                <p className="text-[10px] text-white/45">Fee / return reserve</p>
                <p className="mt-1 font-semibold text-white/80">
                  {formatCents(
                    latestOutcome.economics.estimatedFeeReserveCents,
                    latestOutcome.economics.currency
                  )}
                </p>
              </div>
              <div className="rounded-lg bg-black/30 p-2.5">
                <p className="text-[10px] text-white/45">Gross contribution</p>
                <p className="mt-1 font-semibold text-amber-100">
                  {latestOutcome.economics.grossContributionCents === null
                    ? "Not calculable (HELD)"
                    : `${formatCents(
                        latestOutcome.economics.grossContributionCents,
                        latestOutcome.economics.currency
                      )} (${((latestOutcome.economics.grossMarginBps ?? 0) / 100).toFixed(1)}%)`}
                </p>
              </div>
            </div>
            {latestOutcome.economics.missingInputs.length > 0 ? (
              <ul className="mt-2.5 list-disc space-y-1 pl-5 text-xs text-amber-100/85">
                {latestOutcome.economics.missingInputs.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            ) : null}
          </div>

          {/* Transparent scoring breakdown & explanation */}
          <div className="mt-4 rounded-xl border border-white/10 bg-black/25 p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-indigo-200">
              Scoring Breakdown &amp; Explanation
            </p>
            <p className="mt-2 text-xs leading-5 text-white/75">
              {latestOutcome.scoring.explanation}
            </p>

            <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4 text-xs">
              {[
                [
                  "Demand evidence",
                  latestOutcome.scoring.dimensions.demandEvidence,
                ],
                ["Price fit", latestOutcome.scoring.dimensions.priceFit],
                [
                  "Economics readiness",
                  latestOutcome.scoring.dimensions.economicsReadiness,
                ],
                [
                  "Evidence quality",
                  latestOutcome.scoring.dimensions.evidenceQuality,
                ],
                [
                  "Source authorization",
                  latestOutcome.scoring.dimensions.sourceAuthorization,
                ],
                ["Freshness", latestOutcome.scoring.dimensions.freshness],
                [
                  "Metric completeness",
                  latestOutcome.scoring.dimensions.metricCompleteness,
                ],
              ].map(([label, dim]) => {
                const d = dim as {
                  score: number;
                  weightPct: number;
                  detail: string;
                };
                return (
                  <div
                    key={String(label)}
                    className="rounded-lg border border-white/10 bg-white/[0.03] p-2.5"
                  >
                    <p className="text-[10px] uppercase text-white/45">
                      {String(label)} ({d.weightPct}%)
                    </p>
                    <p className="mt-1 font-bold text-white">{d.score}/100</p>
                    <p className="mt-0.5 text-[11px] text-white/50">
                      {d.detail}
                    </p>
                  </div>
                );
              })}
              <div className="rounded-lg border border-rose-300/15 bg-rose-300/[0.04] p-2.5">
                <p className="text-[10px] uppercase text-rose-200/70">
                  Risk penalty
                </p>
                <p className="mt-1 font-bold text-rose-100">
                  -{latestOutcome.scoring.dimensions.riskPenalty.pointsDeducted}{" "}
                  pts
                </p>
                <p className="mt-0.5 text-[11px] text-rose-100/65">
                  {latestOutcome.scoring.dimensions.riskPenalty.detail}
                </p>
              </div>
            </div>

            <div className="mt-4 grid gap-3 md:grid-cols-3 text-xs">
              <div>
                <p className="font-semibold text-emerald-200">
                  Positive factors
                </p>
                <ul className="mt-1.5 list-disc space-y-1 pl-4 text-white/70">
                  {latestOutcome.scoring.positiveFactors.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="font-semibold text-rose-200">Negative factors</p>
                <ul className="mt-1.5 list-disc space-y-1 pl-4 text-white/70">
                  {latestOutcome.scoring.negativeFactors.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="font-semibold text-amber-200">
                  Active hold reasons ({latestOutcome.scoring.holdReasons.length}
                  )
                </p>
                <ul className="mt-1.5 list-disc space-y-1 pl-4 text-amber-100/80">
                  {latestOutcome.scoring.holdReasons.map((h) => (
                    <li key={h}>{h}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </article>
      ) : null}

      {/* Rejected or Unpersisted Observations Review Panel */}
      {rejectedHistory.length > 0 ? (
        <div
          role="alert"
          className="mt-6 rounded-2xl border border-rose-300/25 bg-rose-300/[0.06] p-5"
        >
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-rose-200">
            Rejected / Unpersisted TikTok Observation Attempts (
            {rejectedHistory.length})
          </p>
          <div className="mt-3 space-y-3">
            {rejectedHistory.map((item, idx) => (
              <article
                key={`${item.recordedAt}-${idx}`}
                className="rounded-xl border border-rose-300/15 bg-black/30 p-3.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-white">
                    {item.productLabel}
                  </span>
                  <code className="rounded bg-rose-500/20 px-2 py-0.5 text-[11px] text-rose-100">
                    {item.code} (HTTP {item.httpStatus})
                  </code>
                </div>
                <p className="mt-1.5 text-rose-100/90">{item.error}</p>
                <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-white/65">
                  {item.reasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
                {item.partialScoring ? (
                  <p className="mt-2 text-amber-100/80">
                    Local validation &amp; scoring passed (score{" "}
                    {item.partialScoring.overallScore}/100, economics{" "}
                    {item.partialObservation?.economics.economicsState}), but
                    Watchtower database persistence was unavailable — not marked
                    persisted.
                  </p>
                ) : null}
              </article>
            ))}
          </div>
        </div>
      ) : null}

      {/* Persisted Watchtower DEMAND_OBSERVATION History (public fields only) */}
      <div className="mt-6 rounded-2xl border border-white/10 bg-black/25 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-indigo-200">
              Persisted Watchtower TikTok Demand Signals
            </p>
            <p className="mt-1 text-xs text-white/45">
              Reads public-safe{" "}
              <code className="text-white/65">watchtower_signals</code>{" "}
              envelopes only (<code>privatePayload</code> is omitted by
              construction).
            </p>
          </div>
          <span className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/55">
            {dbAvailable
              ? `${recentSignals.length} signal(s) loaded`
              : "DB persistence offline"}
          </span>
        </div>

        {!dbAvailable ? (
          <p className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/[0.05] p-3.5 text-xs text-amber-100/85">
            Watchtower PostgreSQL database is not currently connected in this
            environment. No persisted history is fabricated.
          </p>
        ) : recentSignals.length === 0 ? (
          <p className="mt-4 rounded-xl border border-dashed border-white/10 p-4 text-xs text-white/45">
            No TikTok <code className="text-white/65">DEMAND_OBSERVATION</code>{" "}
            signals have been persisted yet.
          </p>
        ) : (
          <div className="mt-4 space-y-3">
            {recentSignals.map((sig) => {
              const pub = sig.publicPayload || {};
              const priceCents =
                typeof pub.currentPriceCents === "number"
                  ? pub.currentPriceCents
                  : null;
              const curr =
                typeof pub.currency === "string" ? pub.currency : "USD";
              return (
                <article
                  key={sig.signalKey}
                  className="rounded-xl border border-white/10 bg-white/[0.025] p-4 text-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={
                            "rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase " +
                            badgeClassForTruthState(sig.truthState)
                          }
                        >
                          {sig.truthState}
                        </span>
                        <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] uppercase text-white/65">
                          {String(pub.sourceStatus || sig.sourceKind)}
                        </span>
                        <span className="rounded-full border border-amber-300/20 bg-amber-300/[0.06] px-2 py-0.5 text-[10px] uppercase text-amber-100">
                          {String(pub.economicsState || "INCOMPLETE_ECONOMICS")}
                        </span>
                        <span className="text-[10px] uppercase text-white/45">
                          {sig.fresh ? "FRESH" : "EXPIRED"}
                        </span>
                      </div>
                      <p className="mt-2 text-sm font-bold text-white">
                        {String(pub.productName || sig.subjectKey)}
                      </p>
                      <p className="mt-0.5 text-white/50">
                        <code>{sig.subjectKey}</code> · Price:{" "}
                        {formatCents(priceCents, curr)} · Observed:{" "}
                        {sig.observedAt}
                      </p>
                    </div>
                    {typeof pub.observationScore === "number" ? (
                      <div className="text-right">
                        <p className="font-display text-xl font-bold text-white">
                          {String(pub.observationScore)}/100
                        </p>
                        <p className="text-[10px] text-white/45">
                          {String(pub.confidenceScore ?? "?")}% conf ·{" "}
                          {String(pub.completenessPct ?? "?")}% comp
                        </p>
                      </div>
                    ) : null}
                  </div>

                  <div className="mt-2.5 grid gap-1.5 text-[11px] text-white/65 md:grid-cols-2">
                    <p className="break-all">
                      <strong>Evidence:</strong> <code>{sig.evidenceRef}</code>
                    </p>
                    {typeof pub.productUrl === "string" ? (
                      <p className="break-all">
                        <strong>Product URL:</strong>{" "}
                        <a
                          href={pub.productUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-indigo-200 underline"
                        >
                          {pub.productUrl}
                        </a>
                      </p>
                    ) : null}
                    {typeof pub.availableMetricsSummary === "string" ? (
                      <p>
                        <strong>Available metrics:</strong>{" "}
                        {pub.availableMetricsSummary}
                      </p>
                    ) : null}
                    {typeof pub.missingMetricsSummary === "string" ? (
                      <p>
                        <strong>Missing/unavailable:</strong>{" "}
                        {pub.missingMetricsSummary}
                      </p>
                    ) : null}
                  </div>
                  {typeof pub.holdReasonsSummary === "string" ? (
                    <p className="mt-2 rounded-lg border border-amber-300/15 bg-amber-300/[0.04] p-2 text-[11px] text-amber-100/80">
                      <strong>Hold gates:</strong> {pub.holdReasonsSummary}
                    </p>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
