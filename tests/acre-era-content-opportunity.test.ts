import test from "node:test";
import assert from "node:assert/strict";
import {
  assessContentOpportunity,
  type OpportunityInput
} from "../src/lib/commerce/acre-era-content-opportunity.ts";

const now = new Date("2026-12-19T12:00:00Z");

const evidence = (value: number) => ({
  value,
  evidenceRef: "fictional-test-evidence",
  observedAt: now.toISOString()
});

function fixture(): OpportunityInput {
  return {
    canonicalProductKey: "fictional-cable-organizer",
    demandScore: evidence(80),
    sampledVideos: evidence(20),
    usefulDemonstrations: evidence(5),
    originalFootageAvailable: true,
    exactProductMatch: true,
    additionalCostCents: 0
  };
}

test("strong sampled opportunity produces draft recommendation", () => {
  const result = assessContentOpportunity(fixture(), now);
  assert.equal(result.opportunityScore, 78);
  assert.equal(result.recommendation, "DRAFT_CONTENT");
});

test("missing demand stays unknown", () => {
  const result = assessContentOpportunity({
    ...fixture(), demandScore: null
  }, now);
  assert.equal(result.opportunityScore, null);
  assert.equal(result.recommendation, "RESEARCH_MORE");
});

test("reported zero demand remains zero", () => {
  const result = assessContentOpportunity({
    ...fixture(), demandScore: evidence(0)
  }, now);
  assert.equal(result.demandScore, 0);
  assert.equal(result.recommendation, "LOW_PRIORITY");
});

test("small sample cannot establish competition gap", () => {
  const result = assessContentOpportunity({
    ...fixture(),
    sampledVideos: evidence(3),
    usefulDemonstrations: evidence(0)
  }, now);
  assert.equal(result.sampledContentGapScore, null);
});

test("stale evidence becomes unavailable", () => {
  const result = assessContentOpportunity({
    ...fixture(),
    demandScore: {
      ...evidence(80),
      observedAt: "2026-12-01T12:00:00Z"
    }
  }, now);
  assert.equal(result.demandScore, null);
});

test("future evidence is rejected", () => {
  assert.throws(() => assessContentOpportunity({
    ...fixture(),
    demandScore: {
      ...evidence(80),
      observedAt: "2026-12-20T12:00:00Z"
    }
  }, now), /INVALID_OBSERVATION_TIME/);
});

test("impossible competition counts are rejected", () => {
  assert.throws(() => assessContentOpportunity({
    ...fixture(),
    usefulDemonstrations: evidence(21)
  }, now), /INVALID_COMPETITION_SAMPLE/);
});

test("paid content acquisition is held", () => {
  const result = assessContentOpportunity({
    ...fixture(), additionalCostCents: 500
  }, now);
  assert.equal(result.recommendation, "HOLD");
});

test("unknown acquisition cost is held", () => {
  const result = assessContentOpportunity({
    ...fixture(), additionalCostCents: null
  }, now);
  assert.equal(result.recommendation, "HOLD");
});

test("missing original footage is held", () => {
  const result = assessContentOpportunity({
    ...fixture(), originalFootageAvailable: false
  }, now);
  assert.equal(result.recommendation, "HOLD");
});

test("mismatched product is held", () => {
  const result = assessContentOpportunity({
    ...fixture(), exactProductMatch: false
  }, now);
  assert.equal(result.recommendation, "HOLD");
});

test("opportunity never grants external authority", () => {
  const result = assessContentOpportunity(fixture(), now);
  assert.equal(result.commercialAuthorization, false);
  assert.equal(result.publishingAuthorized, false);
  assert.equal(result.spendingAuthorized, false);
  assert.equal(result.approvalState, "DRAFT_ONLY");
});
