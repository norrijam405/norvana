import type {
  StoredWatchtowerProjectionRow,
  StoredWatchtowerSignalRow,
  WatchtowerSignalStore,
} from "../../src/lib/watchtower/signal-bus.ts";

/**
 * Strictly test-only append-only Watchtower store harness.
 * Production ingestion always uses PostgreSQL via src/lib/watchtower/signal-bus.ts.
 */
export function createAppendOnlyMemoryWatchtowerStore(): WatchtowerSignalStore & {
  inspectPublicSignals(): Array<Omit<StoredWatchtowerSignalRow, "privatePayload">>;
  inspectProjections(): ReadonlyArray<StoredWatchtowerProjectionRow>;
} {
  let nextSignalId = 1;
  let nextProjectionId = 1;
  const signalsByKey = new Map<string, StoredWatchtowerSignalRow>();
  const projectionsBySignalProjector = new Map<
    string,
    StoredWatchtowerProjectionRow
  >();
  const projectionKeys = new Set<string>();

  return {
    async insertSignalIfAbsent(values) {
      const existing = signalsByKey.get(values.signalKey);
      if (existing) {
        return { inserted: null, current: existing };
      }
      const frozenSignal: StoredWatchtowerSignalRow = Object.freeze({
        id: nextSignalId++,
        ...values,
        publicPayload: Object.freeze(structuredClone(values.publicPayload)),
        privatePayload: Object.freeze(structuredClone(values.privatePayload)),
        createdAt: new Date(),
      });
      signalsByKey.set(values.signalKey, frozenSignal);
      return { inserted: frozenSignal, current: frozenSignal };
    },
    async findProjection(signalId, projector) {
      return projectionsBySignalProjector.get(`${signalId}:${projector}`) ?? null;
    },
    async insertProjectionIfAbsent(values) {
      const composite = `${values.signalId}:${values.projector}`;
      if (
        projectionsBySignalProjector.has(composite) ||
        projectionKeys.has(values.projectionKey)
      ) {
        return;
      }
      const frozenProjection: StoredWatchtowerProjectionRow = Object.freeze({
        id: nextProjectionId++,
        ...values,
        result: Object.freeze(structuredClone(values.result)),
        createdAt: new Date(),
      });
      projectionsBySignalProjector.set(composite, frozenProjection);
      projectionKeys.add(values.projectionKey);
    },
    async listPublicSignals(limit = 50) {
      return Array.from(signalsByKey.values())
        .sort(
          (a, b) =>
            b.observedAt.getTime() - a.observedAt.getTime() || b.id - a.id
        )
        .slice(0, limit)
        .map(({ privatePayload: _omitted, ...publicRow }) => publicRow);
    },
    inspectPublicSignals() {
      return Array.from(signalsByKey.values())
        .sort(
          (a, b) =>
            b.observedAt.getTime() - a.observedAt.getTime() || b.id - a.id
        )
        .map(({ privatePayload: _omitted, ...publicRow }) => publicRow);
    },
    inspectProjections() {
      return Array.from(projectionsBySignalProjector.values());
    },
  };
}
