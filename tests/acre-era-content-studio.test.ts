import test from "node:test";
import assert from "node:assert/strict";

import {
  createContentCampaign,
  type ContentStudioInput
} from "../src/lib/commerce/acre-era-content-studio.ts";

const now = new Date("2026-12-19T12:00:00Z");

const evidence = (value: number) => ({
  value,
  evidenceRef: "fictional-research-evidence",
  observedAt: now.toISOString()
});

function fixture(): ContentStudioInput {
  return {
    opportunity: {
      canonicalProductKey: "fictional-cable-organizer",
      demandScore: evidence(80),
      sampledVideos: evidence(20),
      usefulDemonstrations: evidence(5),
      originalFootageAvailable: true,
      exactProductMatch: true,
      additionalCostCents: 0
    },
    productName: "Cable Organizer",
    problem: {
      en: "Loose cables on a desk.",
      es: "Cables sueltos sobre el escritorio."
    },
    demonstration: {
      en: "Place the cable into the organizer.",
      es: "Coloca el cable en el organizador."
    },
    evidenceRefs: ["fictional-demonstration-evidence"],
    campaignMode: "ORGANIC"
  };
}

test("generates English and Spanish variants", () => {
  const result = createContentCampaign(fixture(), now);
  assert.equal(result.variants.en.language, "en");
  assert.equal(result.variants.es.language, "es");
});

test("generates three hooks per language", () => {
  const result = createContentCampaign(fixture(), now);
  assert.equal(result.variants.en.hooks.length, 3);
  assert.equal(result.variants.es.hooks.length, 3);
});

test("preserves supplied demonstration text", () => {
  const input = fixture();
  const result = createContentCampaign(input, now);

  assert.ok(
    result.variants.en.voiceover.includes(
      input.demonstration.en
    )
  );

  assert.ok(
    result.variants.es.voiceover.includes(
      input.demonstration.es
    )
  );
});

test("shot plan covers twenty seconds without gaps", () => {
  const result = createContentCampaign(fixture(), now);
  let cursor = 0;

  for (const shot of result.shotList) {
    assert.equal(shot.startSecond, cursor);
    assert.ok(shot.endSecond > shot.startSecond);
    cursor = shot.endSecond;
  }

  assert.equal(cursor, result.durationSeconds);
});

test("organic drafts do not invent affiliate relationships", () => {
  const result = createContentCampaign(fixture(), now);
  assert.equal(result.variants.en.disclosureIfAffiliate, null);
  assert.equal(result.variants.es.disclosureIfAffiliate, null);
});

test("affiliate candidates require disclosures and eligibility review", () => {
  const result = createContentCampaign({
    ...fixture(),
    campaignMode: "AFFILIATE_CANDIDATE"
  }, now);

  assert.ok(result.variants.en.disclosureIfAffiliate);
  assert.ok(result.variants.es.disclosureIfAffiliate);
  assert.ok(
    result.reviewRequirements.includes(
      "VERIFY_AFFILIATE_ELIGIBILITY"
    )
  );
});

test("held opportunities cannot generate campaigns", () => {
  const input = fixture();
  input.opportunity.additionalCostCents = 100;

  assert.throws(
    () => createContentCampaign(input, now),
    /OPPORTUNITY_NOT_READY:HOLD/
  );
});

test("incomplete research cannot generate campaigns", () => {
  const input = fixture();
  input.opportunity.demandScore = null;

  assert.throws(
    () => createContentCampaign(input, now),
    /OPPORTUNITY_NOT_READY:RESEARCH_MORE/
  );
});

test("empty product names are rejected", () => {
  assert.throws(
    () => createContentCampaign({
      ...fixture(), productName: ""
    }, now),
    /INVALID_CONTENT_INPUT/
  );
});

test("missing evidence is rejected", () => {
  assert.throws(
    () => createContentCampaign({
      ...fixture(), evidenceRefs: []
    }, now),
    /CONTENT_EVIDENCE_REQUIRED/
  );
});

test("campaign retains opportunity and demonstration evidence", () => {
  const result = createContentCampaign(fixture(), now);

  assert.ok(
    result.evidenceRefs.includes(
      "fictional-research-evidence"
    )
  );

  assert.ok(
    result.evidenceRefs.includes(
      "fictional-demonstration-evidence"
    )
  );
});

test("campaign never grants external authority", () => {
  const result = createContentCampaign(fixture(), now);

  assert.equal(result.approvalState, "DRAFT_ONLY");
  assert.equal(result.publishingAuthorized, false);
  assert.equal(result.commercialAuthorization, false);
  assert.equal(result.spendingAuthorized, false);
  assert.equal(result.additionalCostCents, 0);
});

test("identical inputs produce identical drafts", () => {
  assert.deepEqual(
    createContentCampaign(fixture(), now),
    createContentCampaign(fixture(), now)
  );
});
