import { and, desc, eq, like, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { actionReceipts, watchtowerSignals } from "@/db/schema";
import {
  authenticateCurrentRecoveryAdmin,
  requireCurrentRecoveryAdmin,
  requireCurrentRecoveryAdminRead,
  type RecoveryAdminAuthResult,
} from "@/lib/admin-guard";
import {
  buildTikTokWatchtowerSignalInput,
  inspectTikTokDataAccess,
  normalizeProductIdentity,
  normalizeTikTokObservation,
  scoreTikTokObservation,
  TikTokObservationValidationError,
  validateTikTokEvidenceReference,
  type ActionReceiptVerificationRecord,
  type CrediblePriorObservation,
  type ServerVerificationAttestation,
  type TikTokDataAccessReport,
} from "@/lib/commerce/tiktok-observation-adapter";
import { readJsonObjectLimited } from "@/lib/request-body";
import {
  isExplicitWatchtowerTestContext,
  ingestWatchtowerSignal,
  type WatchtowerSignalStore,
} from "@/lib/watchtower/signal-bus";
import { signalIsFresh } from "@/lib/watchtower/signal-policy";
import { verifyPersistedTikTokReceiptFromPostgres } from "@/lib/watchtower/tiktok-receipt-verifier";

const MAX_SCOUT_REQUEST_BYTES = 32_768;

const ZERO_COMMERCIAL_EFFECTS = Object.freeze({
  affiliateApproved: false,
  productImported: false,
  productPublished: false,
  storefrontPlaced: false,
  customerAlertSent: false,
  purchaseExecuted: false,
  adSpendTriggered: false,
});

export type PublicTikTokWatchtowerSignalSummary = {
  id: number;
  signalKey: string;
  signalType: string;
  subjectType: string;
  subjectKey: string;
  truthState: string;
  sourceKind: string;
  evidenceRef: string;
  observedAt: string;
  expiresAt: string | null;
  publicPayload: Record<string, unknown>;
  payloadDigest: string;
  createdAt: string;
  fresh: boolean;
};

export type ServerVerificationResolver = (input: {
  canonicalProductKey: string;
  verificationEvidenceRef: string;
  now: Date;
}) => Promise<ServerVerificationAttestation | null>;

export type TikTokScoutRouteDeps = {
  now?: () => Date;
  getDataAccess?: () => TikTokDataAccessReport;
  store?: WatchtowerSignalStore;
  requireAdminWrite?: (req: NextRequest) => Promise<NextResponse | null>;
  requireAdminRead?: (req: NextRequest) => Promise<NextResponse | null>;
  verifyServerEvidence?: ServerVerificationResolver;
};

function mapSignalRowToPublicSummary(
  row: {
    id: number;
    signalKey: string;
    signalType: string;
    subjectType: string;
    subjectKey: string;
    truthState: string;
    sourceKind: string;
    evidenceRef: string;
    observedAt: Date;
    expiresAt: Date | null;
    publicPayload: Record<string, unknown>;
    payloadDigest: string;
    createdAt: Date;
  },
  now: Date
): PublicTikTokWatchtowerSignalSummary {
  return {
    id: row.id,
    signalKey: row.signalKey,
    signalType: row.signalType,
    subjectType: row.subjectType,
    subjectKey: row.subjectKey,
    truthState: row.truthState,
    sourceKind: row.sourceKind,
    evidenceRef: row.evidenceRef,
    observedAt: row.observedAt.toISOString(),
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    publicPayload: row.publicPayload,
    payloadDigest: row.payloadDigest,
    createdAt: row.createdAt.toISOString(),
    fresh: signalIsFresh(row, now),
  };
}

async function readRecentPublicTikTokSignalsFromPostgres(
  limit: number,
  now: Date,
  subjectKey?: string
): Promise<PublicTikTokWatchtowerSignalSummary[]> {
  const { db } = await import("@/db");
  const subjectCondition = subjectKey
    ? eq(watchtowerSignals.subjectKey, subjectKey)
    : like(watchtowerSignals.subjectKey, "tiktok:product:%");

  const rows = await db
    .select({
      id: watchtowerSignals.id,
      signalKey: watchtowerSignals.signalKey,
      signalType: watchtowerSignals.signalType,
      subjectType: watchtowerSignals.subjectType,
      subjectKey: watchtowerSignals.subjectKey,
      truthState: watchtowerSignals.truthState,
      sourceKind: watchtowerSignals.sourceKind,
      evidenceRef: watchtowerSignals.evidenceRef,
      observedAt: watchtowerSignals.observedAt,
      expiresAt: watchtowerSignals.expiresAt,
      publicPayload: watchtowerSignals.publicPayload,
      payloadDigest: watchtowerSignals.payloadDigest,
      createdAt: watchtowerSignals.createdAt,
    })
    .from(watchtowerSignals)
    .where(
      and(
        eq(watchtowerSignals.signalType, "DEMAND_OBSERVATION"),
        eq(watchtowerSignals.subjectType, "PRODUCT"),
        subjectCondition
      )
    )
    .orderBy(desc(watchtowerSignals.observedAt), desc(watchtowerSignals.id))
    .limit(limit);

  return rows.map((row) => mapSignalRowToPublicSummary(row, now));
}

type PriorObservationsLookupResult =
  | { ok: true; rows: PublicTikTokWatchtowerSignalSummary[] }
  | { ok: false; errorCode: "TIKTOK_HISTORY_LOOKUP_UNAVAILABLE"; reason: string };

async function loadPriorObservationsForSubject(
  subjectKey: string,
  now: Date,
  store?: WatchtowerSignalStore
): Promise<PriorObservationsLookupResult> {
  try {
    if (store?.listPublicSignals) {
      const listed = await store.listPublicSignals(100);
      const filtered = listed
        .filter(
          (row) =>
            row.signalType === "DEMAND_OBSERVATION" &&
            row.subjectType === "PRODUCT" &&
            row.subjectKey === subjectKey
        )
        .map((row) => mapSignalRowToPublicSummary(row, now));
      return { ok: true, rows: filtered };
    }
    const rows = await readRecentPublicTikTokSignalsFromPostgres(
      50,
      now,
      subjectKey
    );
    return { ok: true, rows };
  } catch {
    return {
      ok: false,
      errorCode: "TIKTOK_HISTORY_LOOKUP_UNAVAILABLE",
      reason:
        "Watchtower historical evidence lookup failed; conflict detection cannot be bypassed.",
    };
  }
}

function statusForValidationCode(code: string): number {
  if (
    code === "TIKTOK_SOURCE_UNAUTHORIZED" ||
    code === "TIKTOK_LIVE_SOURCE_NOT_AUTHORIZED" ||
    code === "TIKTOK_ENGAGEMENT_METRICS_NOT_AUTHORIZED"
  ) {
    return 403;
  }
  if (code === "TIKTOK_DUPLICATE_OBSERVATION") {
    return 409;
  }
  return 400;
}

export function createTikTokScoutRouteHandlers(deps: TikTokScoutRouteDeps = {}) {
  const hasAnyOverride = Boolean(
    deps.now ||
      deps.getDataAccess ||
      deps.store ||
      deps.requireAdminWrite ||
      deps.requireAdminRead ||
      deps.verifyServerEvidence
  );
  if (hasAnyOverride && !isExplicitWatchtowerTestContext()) {
    throw new Error(
      "WATCHTOWER_TEST_OVERRIDES_FORBIDDEN_OUTSIDE_EXPLICIT_TEST_CONTEXT"
    );
  }

  const getNow = deps.now ?? (() => new Date());
  const getDataAccess = deps.getDataAccess ?? (() => inspectTikTokDataAccess());
  const checkWrite = deps.requireAdminWrite ?? requireCurrentRecoveryAdmin;
  const checkRead = deps.requireAdminRead ?? requireCurrentRecoveryAdminRead;
  const verifyServerEvidence: ServerVerificationResolver =
    deps.verifyServerEvidence ??
    ((input) => verifyPersistedTikTokReceiptFromPostgres(input));

  async function handleGet(req: NextRequest) {
    const gate = await checkRead(req);
    if (gate) return gate;

    const now = getNow();
    const dataAccess = getDataAccess();
    const requestedLimit = Number(req.nextUrl.searchParams.get("limit") || 25);
    const limit =
      Number.isInteger(requestedLimit) && requestedLimit > 0
        ? Math.min(requestedLimit, 50)
        : 25;

    let signals: PublicTikTokWatchtowerSignalSummary[] = [];
    let persistenceAvailable = false;
    let persistenceStatusNote: string | null = null;

    try {
      if (deps.store?.listPublicSignals) {
        const rows = await deps.store.listPublicSignals(100);
        signals = rows
          .filter(
            (row) =>
              row.signalType === "DEMAND_OBSERVATION" &&
              row.subjectType === "PRODUCT" &&
              row.subjectKey.startsWith("tiktok:product:")
          )
          .slice(0, limit)
          .map((row) => mapSignalRowToPublicSummary(row, now));
        persistenceAvailable = true;
      } else {
        signals = await readRecentPublicTikTokSignalsFromPostgres(limit, now);
        persistenceAvailable = true;
      }
    } catch {
      persistenceAvailable = false;
      persistenceStatusNote =
        "Watchtower PostgreSQL persistence is currently unreachable or unconfigured; historical signals cannot be read.";
    }

    return NextResponse.json(
      {
        ok: true,
        authority: "OBSERVE_ONLY_NO_COMMERCIAL_AUTHORITY",
        dataAccess,
        persistenceAvailable,
        persistenceStatusNote,
        signals,
        privatePayloadIncluded: false,
      },
      { headers: { "cache-control": "no-store" } }
    );
  }

  async function handlePost(req: NextRequest) {
    const gate = await checkWrite(req);
    if (gate) return gate;

    const parsedBody = await readJsonObjectLimited(req, MAX_SCOUT_REQUEST_BYTES);
    if (!parsedBody.ok) {
      return NextResponse.json(
        {
          ok: false,
          rejected: true,
          code: parsedBody.code,
          error: parsedBody.error,
          reasons: [parsedBody.error],
          commercialEffects: ZERO_COMMERCIAL_EFFECTS,
          privatePayloadIncluded: false,
        },
        {
          status: parsedBody.status,
          headers: { "cache-control": "no-store" },
        }
      );
    }

    const now = getNow();
    const dataAccess = getDataAccess();

    if (parsedBody.body.serverVerification !== undefined) {
      return NextResponse.json(
        {
          ok: false,
          rejected: true,
          persisted: false,
          code: "TIKTOK_SERVER_VERIFICATION_FORBIDDEN_IN_REQUEST",
          error:
            "Caller-supplied serverVerification attestations are forbidden on public/admin ingestion requests.",
          reasons: [
            "VERIFIED status can only be granted from a server-validated action_receipts record.",
          ],
          dataAccess,
          commercialEffects: ZERO_COMMERCIAL_EFFECTS,
          privatePayloadIncluded: false,
        },
        { status: 400, headers: { "cache-control": "no-store" } }
      );
    }

    try {
      // First pass validates identity, source, URL, timestamps, metrics, and evidence
      // without allowing client-supplied VERIFIED promotion.
      const preNormalizedInput =
        String(parsedBody.body.truthState || "").trim().toUpperCase() === "VERIFIED"
          ? { ...parsedBody.body, truthState: "OBSERVED" }
          : parsedBody.body;

      const preNormalized = normalizeTikTokObservation(preNormalizedInput, {
        now,
        dataAccess,
      });

      const priorLookup = await loadPriorObservationsForSubject(
        preNormalized.canonicalProductKey,
        now,
        deps.store
      );

      if (!priorLookup.ok) {
        return NextResponse.json(
          {
            ok: false,
            rejected: false,
            persisted: false,
            holdStatus: "HELD",
            observationEligibleForQualificationReview: false,
            code: priorLookup.errorCode,
            error: priorLookup.reason,
            reasons: [
              priorLookup.reason,
              "Observation is HELD and was not persisted or qualified.",
            ],
            dataAccess,
            commercialEffects: ZERO_COMMERCIAL_EFFECTS,
            privatePayloadIncluded: false,
          },
          { status: 503, headers: { "cache-control": "no-store" } }
        );
      }

      let serverVerification: ServerVerificationAttestation | null = null;
      if (preNormalized.verificationEvidenceRef) {
        try {
          serverVerification = await verifyServerEvidence({
            canonicalProductKey: preNormalized.canonicalProductKey,
            verificationEvidenceRef: preNormalized.verificationEvidenceRef,
            now,
          });
        } catch {
          return NextResponse.json(
            {
              ok: false,
              rejected: false,
              persisted: false,
              holdStatus: "HELD",
              observationEligibleForQualificationReview: false,
              code: "TIKTOK_VERIFICATION_LOOKUP_UNAVAILABLE",
              error:
                "Server verification record lookup failed; VERIFIED promotion cannot proceed.",
              reasons: [
                "Watchtower verification evidence store is unreachable. Observation is HELD.",
              ],
              dataAccess,
              commercialEffects: ZERO_COMMERCIAL_EFFECTS,
              privatePayloadIncluded: false,
            },
            { status: 503, headers: { "cache-control": "no-store" } }
          );
        }
      }

      const crediblePriorObservations: CrediblePriorObservation[] = priorLookup.rows
        .filter((row) => row.fresh && row.signalKey !== preNormalized.signalKey)
        .map((row) => ({
          evidenceRef: row.evidenceRef,
          observedAt: row.observedAt,
          priceCents:
            typeof row.publicPayload.currentPriceCents === "number"
              ? row.publicPayload.currentPriceCents
              : null,
          currency:
            typeof row.publicPayload.currency === "string"
              ? row.publicPayload.currency
              : null,
          unitsSold:
            typeof row.publicPayload.demandCount === "number"
              ? row.publicPayload.demandCount
              : null,
        }));

      const normalized = normalizeTikTokObservation(parsedBody.body, {
        now,
        dataAccess,
        priorObservations: crediblePriorObservations,
        serverVerification,
      });

      const scoring = scoreTikTokObservation(normalized, { now });
      const signalInput = buildTikTokWatchtowerSignalInput(normalized, scoring);

      let ingested;
      try {
        const ingestOptions =
          deps.now || deps.store
            ? {
                ...(deps.now ? { now } : {}),
                ...(deps.store ? { store: deps.store } : {}),
              }
            : undefined;
        ingested = await ingestWatchtowerSignal(signalInput, ingestOptions);
      } catch (persistError) {
        const message =
          persistError instanceof Error
            ? persistError.message
            : "WATCHTOWER_SIGNAL_INGEST_FAILED";

        if (message === "WATCHTOWER_SIGNAL_KEY_COLLISION") {
          return NextResponse.json(
            {
              ok: false,
              rejected: true,
              code: "WATCHTOWER_SIGNAL_KEY_COLLISION",
              error:
                "Signal key collision: an immutable Watchtower signal already exists for this signalKey with a different payload digest.",
              reasons: [
                "Reusing an existing signalKey with altered metrics, price, or evidence is blocked by Watchtower append-only collision protection.",
              ],
              signalKey: normalized.signalKey,
              dataAccess,
              commercialEffects: ZERO_COMMERCIAL_EFFECTS,
              privatePayloadIncluded: false,
            },
            { status: 409, headers: { "cache-control": "no-store" } }
          );
        }

        if (message.startsWith("WATCHTOWER_SIGNAL_")) {
          return NextResponse.json(
            {
              ok: false,
              rejected: true,
              code: message,
              error: "Watchtower Signal Bus rejected the observation payload.",
              reasons: [message],
              dataAccess,
              commercialEffects: ZERO_COMMERCIAL_EFFECTS,
              privatePayloadIncluded: false,
            },
            { status: 400, headers: { "cache-control": "no-store" } }
          );
        }

        return NextResponse.json(
          {
            ok: false,
            rejected: false,
            persisted: false,
            code: "TIKTOK_WATCHTOWER_PERSISTENCE_UNAVAILABLE",
            error:
              "Observation validated and scored, but Watchtower PostgreSQL persistence is currently unavailable.",
            reasons: [
              "Watchtower database connection is not configured or unreachable; persistence was NOT claimed.",
            ],
            dataAccess,
            observation: normalized,
            scoring,
            economics: normalized.economics,
            commercialEffects: ZERO_COMMERCIAL_EFFECTS,
            privatePayloadIncluded: false,
          },
          { status: 503, headers: { "cache-control": "no-store" } }
        );
      }

      return NextResponse.json(
        {
          ok: true,
          rejected: false,
          persisted: true,
          authority: "OBSERVE_ONLY_NO_COMMERCIAL_AUTHORITY",
          dataAccess,
          observation: normalized,
          scoring,
          economics: normalized.economics,
          watchtower: {
            signal: {
              ...ingested.signal,
              sourceKind: normalized.watchtowerSourceKind,
              evidenceRef: normalized.evidenceRef,
              observedAt: normalized.observedAt,
              expiresAt: normalized.expiresAt,
            },
            inserted: ingested.inserted,
            idempotentReplay: ingested.idempotentReplay,
            projection: ingested.projection,
          },
          commercialEffects: ZERO_COMMERCIAL_EFFECTS,
          privatePayloadIncluded: false,
        },
        {
          status: ingested.inserted && !ingested.idempotentReplay ? 201 : 200,
          headers: { "cache-control": "no-store" },
        }
      );
    } catch (error) {
      if (error instanceof TikTokObservationValidationError) {
        return NextResponse.json(
          {
            ok: false,
            rejected: true,
            code: error.code,
            error: error.message,
            reasons: error.reasons,
            dataAccess,
            commercialEffects: ZERO_COMMERCIAL_EFFECTS,
            privatePayloadIncluded: false,
          },
          {
            status: statusForValidationCode(error.code),
            headers: { "cache-control": "no-store" },
          }
        );
      }

      return NextResponse.json(
        {
          ok: false,
          rejected: true,
          code: "TIKTOK_OBSERVATION_INTERNAL_ERROR",
          error: "Unable to process TikTok observation request.",
          reasons: ["Unexpected validation or processing failure."],
          dataAccess,
          commercialEffects: ZERO_COMMERCIAL_EFFECTS,
          privatePayloadIncluded: false,
        },
        { status: 500, headers: { "cache-control": "no-store" } }
      );
    }
  }

  return { GET: handleGet, POST: handlePost };
}

export type TikTokVerificationReceiptStore = {
  findLatestProductVerificationReceipt: (
    canonicalProductKey: string,
    verificationEvidenceRef: string
  ) => Promise<ActionReceiptVerificationRecord | null>;
  insertVerificationReceipt: (input: {
    actionType: "TIKTOK_OBSERVATION_VERIFICATION";
    authorityClass: "OBSERVE";
    subjectType: "PRODUCT";
    subjectId: string;
    status: "VERIFIED" | "REVOKED";
    actor: string;
    details: Record<string, unknown>;
    createdAt: Date;
  }) => Promise<ActionReceiptVerificationRecord>;
};

export type TikTokVerificationRouteDeps = {
  now?: () => Date;
  store?: WatchtowerSignalStore;
  receiptStore?: TikTokVerificationReceiptStore;
  authenticateAdminWrite?: (req: NextRequest) => Promise<RecoveryAdminAuthResult>;
};

async function findLatestProductVerificationReceiptFromPostgres(
  canonicalProductKey: string,
  verificationEvidenceRef: string
): Promise<ActionReceiptVerificationRecord | null> {
  const { db } = await import("@/db");
  const rows = await db
    .select({
      id: actionReceipts.id,
      actionType: actionReceipts.actionType,
      subjectType: actionReceipts.subjectType,
      subjectId: actionReceipts.subjectId,
      status: actionReceipts.status,
      actor: actionReceipts.actor,
      details: actionReceipts.details,
      createdAt: actionReceipts.createdAt,
    })
    .from(actionReceipts)
    .where(
      and(
        eq(actionReceipts.actionType, "TIKTOK_OBSERVATION_VERIFICATION"),
        eq(actionReceipts.subjectType, "PRODUCT"),
        eq(actionReceipts.subjectId, canonicalProductKey),
        sql`${actionReceipts.details}->>'verificationEvidenceRef' = ${verificationEvidenceRef}`
      )
    )
    .orderBy(desc(actionReceipts.id))
    .limit(1);

  return rows[0] ?? null;
}

async function insertProductVerificationReceiptToPostgres(input: {
  actionType: "TIKTOK_OBSERVATION_VERIFICATION";
  authorityClass: "OBSERVE";
  subjectType: "PRODUCT";
  subjectId: string;
  status: "VERIFIED" | "REVOKED";
  actor: string;
  details: Record<string, unknown>;
  createdAt: Date;
}): Promise<ActionReceiptVerificationRecord> {
  const { db } = await import("@/db");
  const [inserted] = await db
    .insert(actionReceipts)
    .values({
      actionType: input.actionType,
      authorityClass: input.authorityClass,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      status: input.status,
      actor: input.actor,
      details: input.details,
      createdAt: input.createdAt,
    })
    .returning({
      id: actionReceipts.id,
      actionType: actionReceipts.actionType,
      subjectType: actionReceipts.subjectType,
      subjectId: actionReceipts.subjectId,
      status: actionReceipts.status,
      actor: actionReceipts.actor,
      details: actionReceipts.details,
      createdAt: actionReceipts.createdAt,
    });

  if (!inserted) {
    throw new Error("TIKTOK_VERIFICATION_RECEIPT_INSERT_FAILED");
  }
  return inserted;
}

const FORBIDDEN_CLIENT_RECEIPT_FIELDS = [
  "serverValidated",
  "verified",
  "status",
  "actor",
  "verifiedAt",
  "issuedAt",
  "revoked",
  "details",
  "authorityClass",
  "actionType",
] as const;

export function createTikTokVerificationRouteHandlers(
  deps: TikTokVerificationRouteDeps = {}
) {
  const hasAnyOverride = Boolean(
    deps.now || deps.store || deps.receiptStore || deps.authenticateAdminWrite
  );
  if (hasAnyOverride && !isExplicitWatchtowerTestContext()) {
    throw new Error(
      "WATCHTOWER_TEST_OVERRIDES_FORBIDDEN_OUTSIDE_EXPLICIT_TEST_CONTEXT"
    );
  }

  const getNow = deps.now ?? (() => new Date());
  const authenticateWrite =
    deps.authenticateAdminWrite ?? ((req) => authenticateCurrentRecoveryAdmin(req));
  const findLatestReceipt =
    deps.receiptStore?.findLatestProductVerificationReceipt ??
    findLatestProductVerificationReceiptFromPostgres;
  const insertReceipt =
    deps.receiptStore?.insertVerificationReceipt ??
    insertProductVerificationReceiptToPostgres;

  async function handlePost(req: NextRequest) {
    const auth = await authenticateWrite(req);
    if (!auth.ok) return auth.response;

    const parsedBody = await readJsonObjectLimited(req, MAX_SCOUT_REQUEST_BYTES);
    if (!parsedBody.ok) {
      return NextResponse.json(
        {
          ok: false,
          rejected: true,
          code: parsedBody.code,
          error: parsedBody.error,
          commercialEffects: ZERO_COMMERCIAL_EFFECTS,
        },
        {
          status: parsedBody.status,
          headers: { "cache-control": "no-store" },
        }
      );
    }

    for (const forbiddenKey of FORBIDDEN_CLIENT_RECEIPT_FIELDS) {
      if (parsedBody.body[forbiddenKey] !== undefined) {
        return NextResponse.json(
          {
            ok: false,
            rejected: true,
            code: "TIKTOK_RECEIPT_CLIENT_FIELDS_FORBIDDEN",
            error: `Client-supplied field '${forbiddenKey}' is forbidden when issuing a server verification receipt.`,
            commercialEffects: ZERO_COMMERCIAL_EFFECTS,
          },
          { status: 400, headers: { "cache-control": "no-store" } }
        );
      }
    }

    const now = getNow();

    try {
      const { canonicalProductId, canonicalProductKey } =
        normalizeProductIdentity(
          parsedBody.body.productId ?? parsedBody.body.externalProductId
        );
      const validatedEvidence = validateTikTokEvidenceReference(
        parsedBody.body.verificationEvidenceRef,
        "MANUAL_EVIDENCE",
        canonicalProductId,
        "verificationEvidenceRef"
      );

      const priorLookup = await loadPriorObservationsForSubject(
        canonicalProductKey,
        now,
        deps.store
      );
      if (!priorLookup.ok) {
        return NextResponse.json(
          {
            ok: false,
            rejected: false,
            persisted: false,
            code: "TIKTOK_VERIFICATION_LOOKUP_UNAVAILABLE",
            error:
              "Watchtower observation lookup failed; cannot issue a server verification receipt.",
            commercialEffects: ZERO_COMMERCIAL_EFFECTS,
          },
          { status: 503, headers: { "cache-control": "no-store" } }
        );
      }

      if (priorLookup.rows.length === 0) {
        return NextResponse.json(
          {
            ok: false,
            rejected: true,
            persisted: false,
            code: "TIKTOK_OBSERVATION_REQUIRED_FOR_VERIFICATION",
            error:
              "At least one persisted TikTok demand observation is required before issuing a verification receipt.",
            commercialEffects: ZERO_COMMERCIAL_EFFECTS,
          },
          { status: 409, headers: { "cache-control": "no-store" } }
        );
      }

      if (
        priorLookup.rows.some(
          (row) => row.evidenceRef === validatedEvidence.normalizedRef
        )
      ) {
        return NextResponse.json(
          {
            ok: false,
            rejected: true,
            persisted: false,
            code: "TIKTOK_VERIFICATION_EVIDENCE_DUPLICATE",
            error:
              "verificationEvidenceRef must be independent corroborating evidence, not a copy of an existing observation's primary evidenceRef.",
            commercialEffects: ZERO_COMMERCIAL_EFFECTS,
          },
          { status: 400, headers: { "cache-control": "no-store" } }
        );
      }

      let latestMatching: ActionReceiptVerificationRecord | null;
      try {
        latestMatching = await findLatestReceipt(
          canonicalProductKey,
          validatedEvidence.normalizedRef
        );
      } catch {
        return NextResponse.json(
          {
            ok: false,
            rejected: false,
            persisted: false,
            code: "TIKTOK_VERIFICATION_LOOKUP_UNAVAILABLE",
            error:
              "Action receipt store lookup failed; cannot issue a server verification receipt.",
            commercialEffects: ZERO_COMMERCIAL_EFFECTS,
          },
          { status: 503, headers: { "cache-control": "no-store" } }
        );
      }

      if (latestMatching) {
        const latestDetails =
          latestMatching.details &&
          typeof latestMatching.details === "object" &&
          !Array.isArray(latestMatching.details)
            ? latestMatching.details
            : null;
        if (
          latestMatching.status === "REVOKED" ||
          latestDetails?.revoked === true
        ) {
          return NextResponse.json(
            {
              ok: false,
              rejected: true,
              persisted: false,
              code: "TIKTOK_VERIFICATION_RECEIPT_REVOKED",
              error:
                "This verification evidence reference has been revoked and cannot be re-issued.",
              commercialEffects: ZERO_COMMERCIAL_EFFECTS,
            },
            { status: 409, headers: { "cache-control": "no-store" } }
          );
        }

        if (
          latestMatching.status === "VERIFIED" &&
          latestDetails?.serverValidated === true
        ) {
          return NextResponse.json(
            {
              ok: true,
              idempotentReplay: true,
              persisted: true,
              receipt: latestMatching,
              commercialEffects: ZERO_COMMERCIAL_EFFECTS,
            },
            { status: 200, headers: { "cache-control": "no-store" } }
          );
        }
      }

      const inserted = await insertReceipt({
        actionType: "TIKTOK_OBSERVATION_VERIFICATION",
        authorityClass: "OBSERVE",
        subjectType: "PRODUCT",
        subjectId: canonicalProductKey,
        status: "VERIFIED",
        actor: auth.actor,
        details: {
          canonicalProductKey,
          verificationEvidenceRef: validatedEvidence.normalizedRef,
          serverValidated: true,
          revoked: false,
          attestationKind: "AUTHORIZED_ADMIN_ATTESTATION",
          issuedAt: now.toISOString(),
          evidenceKind: validatedEvidence.isStructuredCapture
            ? "STRUCTURED_CAPTURE"
            : "TIKTOK_URL",
          corroboratingSignalCount: priorLookup.rows.length,
        },
        createdAt: now,
      });

      return NextResponse.json(
        {
          ok: true,
          idempotentReplay: false,
          persisted: true,
          receipt: inserted,
          commercialEffects: ZERO_COMMERCIAL_EFFECTS,
        },
        { status: 201, headers: { "cache-control": "no-store" } }
      );
    } catch (error) {
      if (error instanceof TikTokObservationValidationError) {
        return NextResponse.json(
          {
            ok: false,
            rejected: true,
            persisted: false,
            code: error.code,
            error: error.message,
            reasons: error.reasons,
            commercialEffects: ZERO_COMMERCIAL_EFFECTS,
          },
          {
            status: statusForValidationCode(error.code),
            headers: { "cache-control": "no-store" },
          }
        );
      }

      return NextResponse.json(
        {
          ok: false,
          rejected: false,
          persisted: false,
          code: "TIKTOK_VERIFICATION_RECEIPT_UNAVAILABLE",
          error: "Unable to persist server verification receipt.",
          commercialEffects: ZERO_COMMERCIAL_EFFECTS,
        },
        { status: 503, headers: { "cache-control": "no-store" } }
      );
    }
  }

  async function handleDelete(req: NextRequest) {
    const auth = await authenticateWrite(req);
    if (!auth.ok) return auth.response;

    const parsedBody = await readJsonObjectLimited(req, MAX_SCOUT_REQUEST_BYTES);
    if (!parsedBody.ok) {
      return NextResponse.json(
        {
          ok: false,
          rejected: true,
          code: parsedBody.code,
          error: parsedBody.error,
          commercialEffects: ZERO_COMMERCIAL_EFFECTS,
        },
        {
          status: parsedBody.status,
          headers: { "cache-control": "no-store" },
        }
      );
    }

    const now = getNow();
    try {
      const { canonicalProductId, canonicalProductKey } =
        normalizeProductIdentity(
          parsedBody.body.productId ?? parsedBody.body.externalProductId
        );
      const validatedEvidence = validateTikTokEvidenceReference(
        parsedBody.body.verificationEvidenceRef,
        "MANUAL_EVIDENCE",
        canonicalProductId,
        "verificationEvidenceRef"
      );

      const reason =
        typeof parsedBody.body.reason === "string" &&
        parsedBody.body.reason.trim()
          ? parsedBody.body.reason.trim().slice(0, 300)
          : "Revoked by recovery administrator.";

      const inserted = await insertReceipt({
        actionType: "TIKTOK_OBSERVATION_VERIFICATION",
        authorityClass: "OBSERVE",
        subjectType: "PRODUCT",
        subjectId: canonicalProductKey,
        status: "REVOKED",
        actor: auth.actor,
        details: {
          canonicalProductKey,
          verificationEvidenceRef: validatedEvidence.normalizedRef,
          serverValidated: false,
          revoked: true,
          revokedAt: now.toISOString(),
          reason,
        },
        createdAt: now,
      });

      return NextResponse.json(
        {
          ok: true,
          revoked: true,
          persisted: true,
          receipt: inserted,
          commercialEffects: ZERO_COMMERCIAL_EFFECTS,
        },
        { status: 200, headers: { "cache-control": "no-store" } }
      );
    } catch (error) {
      if (error instanceof TikTokObservationValidationError) {
        return NextResponse.json(
          {
            ok: false,
            rejected: true,
            persisted: false,
            code: error.code,
            error: error.message,
            reasons: error.reasons,
            commercialEffects: ZERO_COMMERCIAL_EFFECTS,
          },
          {
            status: statusForValidationCode(error.code),
            headers: { "cache-control": "no-store" },
          }
        );
      }

      return NextResponse.json(
        {
          ok: false,
          rejected: false,
          persisted: false,
          code: "TIKTOK_VERIFICATION_RECEIPT_UNAVAILABLE",
          error: "Unable to record revocation receipt.",
          commercialEffects: ZERO_COMMERCIAL_EFFECTS,
        },
        { status: 503, headers: { "cache-control": "no-store" } }
      );
    }
  }

  return { POST: handlePost, DELETE: handleDelete };
}
