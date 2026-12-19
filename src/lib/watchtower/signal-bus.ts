import { and, eq } from "drizzle-orm";
import {
  watchtowerSignalProjections,
  watchtowerSignals,
} from "@/db/schema";
import type { CustomerAlertSignal } from "@/lib/customer-intent/alert-policy";
import {
  parseWatchtowerSignal,
  type WatchtowerSignalInput,
} from "./signal-policy";
import { projectWatchtowerSignalToCustomerAlert } from "./signal-projector";

const CUSTOMER_ALERT_PROJECTOR = "CUSTOMER_ALERT_R0";

export type StoredWatchtowerSignalRow = {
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
  privatePayload: Record<string, unknown>;
  payloadDigest: string;
  createdAt: Date;
};

export type StoredWatchtowerProjectionRow = {
  id: number;
  signalId: number;
  projector: string;
  projectionKey: string;
  result: Record<string, unknown>;
  createdAt: Date;
};

export type WatchtowerSignalStore = {
  insertSignalIfAbsent(
    values: Omit<StoredWatchtowerSignalRow, "id" | "createdAt">
  ): Promise<{ inserted: StoredWatchtowerSignalRow | null; current: StoredWatchtowerSignalRow | null }>;
  findProjection(
    signalId: number,
    projector: string
  ): Promise<StoredWatchtowerProjectionRow | null>;
  insertProjectionIfAbsent(
    values: Omit<StoredWatchtowerProjectionRow, "id" | "createdAt">
  ): Promise<void>;
  listPublicSignals?(limit?: number): Promise<
    Array<Omit<StoredWatchtowerSignalRow, "privatePayload">>
  >;
};

export type IngestWatchtowerSignalOptions = {
  now?: Date;
  store?: WatchtowerSignalStore;
  evaluateCustomerAlerts?: (
    signal: CustomerAlertSignal
  ) => Promise<Record<string, unknown>>;
};


export function isExplicitWatchtowerTestContext(): boolean {
  return (
    process.env.NODE_ENV === "test" &&
    process.env.IGNIAQUA_WATCHTOWER_ALLOW_MEMORY_STORE_FOR_TESTS === "1"
  );
}

export function assertWatchtowerMemoryStoreInjectionAllowed(
  store: WatchtowerSignalStore | undefined
) {
  if (!store) return;

  if (isExplicitWatchtowerTestContext()) {
    return;
  }

  throw new Error(
    "WATCHTOWER_MEMORY_STORE_FORBIDDEN_OUTSIDE_EXPLICIT_TEST_CONTEXT"
  );
}

export function assertWatchtowerTestOverridesAllowed(
  options?: IngestWatchtowerSignalOptions
) {
  if (!options) return;
  assertWatchtowerMemoryStoreInjectionAllowed(options.store);

  if (options.evaluateCustomerAlerts && !isExplicitWatchtowerTestContext()) {
    throw new Error(
      "WATCHTOWER_TEST_EVALUATOR_FORBIDDEN_OUTSIDE_EXPLICIT_TEST_CONTEXT"
    );
  }

  if (options.now !== undefined && !isExplicitWatchtowerTestContext()) {
    throw new Error(
      "WATCHTOWER_TEST_CLOCK_FORBIDDEN_OUTSIDE_EXPLICIT_TEST_CONTEXT"
    );
  }
}
async function createDefaultPostgresStore(): Promise<WatchtowerSignalStore> {
  const { db } = await import("@/db");
  return {
    async insertSignalIfAbsent(values) {
      const [inserted] = await db
        .insert(watchtowerSignals)
        .values(values)
        .onConflictDoNothing({ target: watchtowerSignals.signalKey })
        .returning();

      const current =
        inserted ??
        (
          await db
            .select()
            .from(watchtowerSignals)
            .where(eq(watchtowerSignals.signalKey, values.signalKey))
            .limit(1)
        )[0] ??
        null;

      return {
        inserted: inserted ?? null,
        current,
      };
    },
    async findProjection(signalId, projector) {
      const [existingProjection] = await db
        .select()
        .from(watchtowerSignalProjections)
        .where(
          and(
            eq(watchtowerSignalProjections.signalId, signalId),
            eq(watchtowerSignalProjections.projector, projector)
          )
        )
        .limit(1);
      return existingProjection ?? null;
    },
    async insertProjectionIfAbsent(values) {
      await db
        .insert(watchtowerSignalProjections)
        .values(values)
        .onConflictDoNothing({
          target: [
            watchtowerSignalProjections.signalId,
            watchtowerSignalProjections.projector,
          ],
        });
    },
  };
}

export async function ingestWatchtowerSignal(
  input: WatchtowerSignalInput,
  options?: IngestWatchtowerSignalOptions
) {
  assertWatchtowerTestOverridesAllowed(options);
  const parsed = parseWatchtowerSignal(input, options?.now);
  const store = options?.store ?? (await createDefaultPostgresStore());

  const { inserted, current: signal } = await store.insertSignalIfAbsent({
    signalKey: parsed.signalKey,
    signalType: parsed.signalType,
    subjectType: parsed.subjectType,
    subjectKey: parsed.subjectKey,
    truthState: parsed.truthState,
    sourceKind: parsed.sourceKind,
    evidenceRef: parsed.evidenceRef,
    observedAt: parsed.observedAt,
    expiresAt: parsed.expiresAt,
    publicPayload: parsed.publicPayload,
    privatePayload: parsed.privatePayload,
    payloadDigest: parsed.payloadDigest,
  });

  if (!signal) throw new Error("WATCHTOWER_SIGNAL_PERSIST_FAILED");

  if (signal.payloadDigest !== parsed.payloadDigest) {
    throw new Error("WATCHTOWER_SIGNAL_KEY_COLLISION");
  }

  const existingProjection = await store.findProjection(
    signal.id,
    CUSTOMER_ALERT_PROJECTOR
  );

  if (existingProjection) {
    return {
      inserted: Boolean(inserted),
      signal: {
        id: signal.id,
        signalKey: signal.signalKey,
        signalType: signal.signalType,
        subjectType: signal.subjectType,
        subjectKey: signal.subjectKey,
        truthState: signal.truthState,
        payloadDigest: signal.payloadDigest,
      },
      projection: existingProjection.result,
      idempotentReplay: true,
    };
  }

  const customerAlert = projectWatchtowerSignalToCustomerAlert({
    signalKey: signal.signalKey,
    signalType: signal.signalType,
    subjectType: signal.subjectType,
    subjectKey: signal.subjectKey,
    truthState: signal.truthState,
    evidenceRef: signal.evidenceRef,
    publicPayload: signal.publicPayload,
  });

  let result: Record<string, unknown>;
  if (customerAlert) {
    const evaluator =
      options?.evaluateCustomerAlerts ??
      (await import("@/lib/customer-intent/alert-evaluator"))
        .evaluateAndQueueCustomerAlerts;
    result = await evaluator(customerAlert);
  } else {
    result = {
      matched: 0,
      queued: 0,
      deduplicated: 0,
      deliveryAuthority: "QUEUE_ONLY_NO_EXTERNAL_DELIVERY",
      projection: "NO_CUSTOMER_ALERT",
    };
  }

  const projectionKey = `customer-alert-r0:${signal.id}`;

  await store.insertProjectionIfAbsent({
    signalId: signal.id,
    projector: CUSTOMER_ALERT_PROJECTOR,
    projectionKey,
    result,
  });

  return {
    inserted: Boolean(inserted),
    signal: {
      id: signal.id,
      signalKey: signal.signalKey,
      signalType: signal.signalType,
      subjectType: signal.subjectType,
      subjectKey: signal.subjectKey,
      truthState: signal.truthState,
      payloadDigest: signal.payloadDigest,
    },
    projection: result,
    idempotentReplay: false,
  };
}
