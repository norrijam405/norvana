import { and, desc, eq, sql } from "drizzle-orm";
import { actionReceipts } from "@/db/schema";
import { isExplicitWatchtowerTestContext } from "@/lib/watchtower/signal-bus";

export type ServerVerificationAttestation = {
  verified: boolean;
  verificationEvidenceRef: string;
  verifiedBy: string;
  verifiedAt: string;
};

export type ActionReceiptVerificationRecord = {
  id: number;
  actionType: string;
  subjectType: string;
  subjectId: string;
  status: string;
  actor: string;
  details: Record<string, unknown>;
  createdAt: Date | string;
};

/**
 * Module-private WeakSet of server-resolved verification attestations.
 * Only persisted-receipt resolution in this module (or the test-context-gated
 * test resolver) can register an attestation here; arbitrary application
 * modules cannot mint trusted attestations from fabricated objects.
 */
const TRUSTED_SERVER_ATTESTATIONS = new WeakSet<ServerVerificationAttestation>();

export function isTrustedServerVerificationAttestation(
  attestation: ServerVerificationAttestation | null | undefined
): boolean {
  return Boolean(attestation && TRUSTED_SERVER_ATTESTATIONS.has(attestation));
}

function validateAndMintAttestationFromPersistedRow(
  row: ActionReceiptVerificationRecord,
  input: {
    canonicalProductKey: string;
    verificationEvidenceRef: string;
  }
): ServerVerificationAttestation | null {
  if (
    !row ||
    !Number.isInteger(row.id) ||
    row.id <= 0 ||
    row.actionType !== "TIKTOK_OBSERVATION_VERIFICATION" ||
    row.subjectType !== "PRODUCT" ||
    row.subjectId !== input.canonicalProductKey ||
    typeof row.actor !== "string" ||
    !row.actor.trim()
  ) {
    return null;
  }

  const details =
    row.details && typeof row.details === "object" && !Array.isArray(row.details)
      ? row.details
      : null;
  if (
    !details ||
    details.verificationEvidenceRef !== input.verificationEvidenceRef
  ) {
    return null;
  }

  if (row.status === "REVOKED" || details.revoked === true) {
    return null;
  }

  if (row.status !== "VERIFIED" || details.serverValidated !== true) {
    return null;
  }

  if (
    typeof details.canonicalProductKey === "string" &&
    details.canonicalProductKey !== input.canonicalProductKey
  ) {
    return null;
  }

  const createdAtDate =
    row.createdAt instanceof Date
      ? row.createdAt
      : new Date(String(row.createdAt));
  if (!Number.isFinite(createdAtDate.getTime())) {
    return null;
  }

  const attestation: ServerVerificationAttestation = Object.freeze({
    verified: true,
    verificationEvidenceRef: input.verificationEvidenceRef,
    verifiedBy: `action_receipt:${row.id}:${row.actor.trim()}`,
    verifiedAt: createdAtDate.toISOString(),
  });
  TRUSTED_SERVER_ATTESTATIONS.add(attestation);
  return attestation;
}

/**
 * Production persisted-receipt resolver. Queries PostgreSQL action_receipts
 * specifically for the exact product key and verificationEvidenceRef, taking
 * the latest matching record so historical revocations always govern even when
 * many unrelated receipts exist for the same product.
 */
export async function verifyPersistedTikTokReceiptFromPostgres(input: {
  canonicalProductKey: string;
  verificationEvidenceRef: string;
}): Promise<ServerVerificationAttestation | null> {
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
        eq(actionReceipts.subjectId, input.canonicalProductKey),
        sql`${actionReceipts.details}->>'verificationEvidenceRef' = ${input.verificationEvidenceRef}`
      )
    )
    .orderBy(desc(actionReceipts.id))
    .limit(1);

  const latest = rows[0];
  if (!latest) return null;

  return validateAndMintAttestationFromPersistedRow(latest, input);
}

/**
 * Test-only receipt resolver for isolated in-memory verification tests.
 * Strictly blocked outside explicit test context.
 */
export function resolveAttestationFromReceiptRowsForTests(
  rows: readonly ActionReceiptVerificationRecord[],
  input: {
    canonicalProductKey: string;
    verificationEvidenceRef: string;
  }
): ServerVerificationAttestation | null {
  if (!isExplicitWatchtowerTestContext()) {
    throw new Error(
      "WATCHTOWER_TEST_OVERRIDES_FORBIDDEN_OUTSIDE_EXPLICIT_TEST_CONTEXT"
    );
  }

  const matching = rows
    .filter((row) => {
      const details =
        row.details &&
        typeof row.details === "object" &&
        !Array.isArray(row.details)
          ? row.details
          : null;
      return (
        row.actionType === "TIKTOK_OBSERVATION_VERIFICATION" &&
        row.subjectType === "PRODUCT" &&
        row.subjectId === input.canonicalProductKey &&
        details?.verificationEvidenceRef === input.verificationEvidenceRef
      );
    })
    .sort((a, b) => b.id - a.id);

  const latest = matching[0];
  if (!latest) return null;

  return validateAndMintAttestationFromPersistedRow(latest, input);
}
