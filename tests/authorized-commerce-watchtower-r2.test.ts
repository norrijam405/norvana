import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  AUTHORIZED_COMMERCE_PROVIDERS,
  providerBySlug,
} from "../src/lib/commerce/provider-registry.ts";
import {
  canDisplayExternalProductImage,
  evaluateAffiliateDestination,
} from "../src/lib/commerce/affiliate-policy.ts";
import {
  calculateContributionEconomics,
  intelligenceCompleteness,
} from "../src/lib/watchtower/intelligence.ts";
import {
  AFFILIATE_PROGRAMS,
} from "../src/lib/watchtower/affiliate-programs.ts";
import { affiliateFeedSourceForProvider, isDeclaredAffiliateFeedSource } from "../src/lib/commerce/affiliate-feed-contract.ts";

test("provider registry covers the intended electronics, fashion, luxury and affiliate lanes", () => {
  const slugs = new Set(AUTHORIZED_COMMERCE_PROVIDERS.map((provider) => provider.slug));
  for (const slug of [
    "awin-affiliate",
    "nike-authorized-retailer",
    "nike-affiliate",
    "apple-partner-network",
    "ingram-micro",
    "td-synnex",
    "petra",
    "joor",
    "nuorder",
    "le-new-black",
    "brandsgateway",
    "brandsdistribution",
    "entrupy",
    "legitapp",
    "bstock",
    "farfetch-affiliate",
  ]) {
    assert.equal(slugs.has(slug), true, slug);
  }

  assert.equal(providerBySlug("awin-affiliate")?.state, "QUALIFICATION_REQUIRED");
  assert.equal(providerBySlug("nike-affiliate")?.state, "APPLICATION_REQUIRED");
  assert.equal(providerBySlug("brandsgateway")?.state, "PAID_ACCESS_REQUIRED");
});

test("affiliate redirect policy is HTTPS and provider-host bound", () => {
  const awinValid = evaluateAffiliateDestination({ providerSlug: "awin-affiliate", destinationUrl: "https://www.awin1.com/cread.php?awinmid=12345&awinaffid=6789" });
  assert.equal(awinValid.ok, true);
  const awinShort = evaluateAffiliateDestination({ providerSlug: "awin-affiliate", destinationUrl: "https://tidd.ly/example" });
  assert.equal(awinShort.ok, true);
  const awinDirect = evaluateAffiliateDestination({ providerSlug: "awin-affiliate", destinationUrl: "https://merchant.example/product" });
  assert.equal(awinDirect.ok, false);
  const valid = evaluateAffiliateDestination({
    providerSlug: "nike-affiliate",
    destinationUrl: "https://www.nike.com/t/example",
  });
  assert.equal(valid.ok, true);

  const wrongHost = evaluateAffiliateDestination({
    providerSlug: "nike-affiliate",
    destinationUrl: "https://example.com/fake",
  });
  assert.equal(wrongHost.ok, false);

  const insecure = evaluateAffiliateDestination({
    providerSlug: "farfetch-affiliate",
    destinationUrl: "http://www.farfetch.com/item",
  });
  assert.equal(insecure.ok, false);
});

test("external product imagery requires explicit rights state", () => {
  assert.equal(canDisplayExternalProductImage("AFFILIATE_FEED_AUTHORIZED"), true);
  assert.equal(canDisplayExternalProductImage("BRAND_AUTHORIZED"), true);
  assert.equal(canDisplayExternalProductImage("SUPPLIER_AUTHORIZED"), true);
  assert.equal(canDisplayExternalProductImage("OWNED"), true);
  assert.equal(canDisplayExternalProductImage("LEGACY_UNVERIFIED"), false);
  assert.equal(canDisplayExternalProductImage(""), false);
});

test("contribution economics includes landed and risk reserves", () => {
  const result = calculateContributionEconomics({
    salePriceCents: 10_000,
    productCostCents: 5_000,
    outboundShippingCents: 800,
    paymentFeeCents: 320,
    returnReserveCents: 500,
    fraudReserveCents: 100,
    warrantyReserveCents: 100,
    customerAcquisitionCostCents: 1_000,
  });

  assert.equal(result.grossRevenueCents, 10_000);
  assert.equal(result.totalCostCents, 7_820);
  assert.equal(result.contributionCents, 2_180);
  assert.equal(result.contributionMarginBps, 2180);
});

test("affiliate economics use commission as revenue basis", () => {
  const result = calculateContributionEconomics({
    salePriceCents: 30_000,
    affiliateCommissionCents: 2_400,
    customerAcquisitionCostCents: 900,
  });
  assert.equal(result.revenueBasis, "AFFILIATE_COMMISSION");
  assert.equal(result.grossRevenueCents, 2_400);
  assert.equal(result.contributionCents, 1_500);
});

test("Watchtower completeness is explicit instead of guessing unknown data", () => {
  const completeness = intelligenceCompleteness({
    identity: { title: "Example" },
    pricing: {
      retailPrice: { status: "OBSERVED", value: 100 },
    },
    supply: {
      stock: { status: "OBSERVED", value: 10 },
      shipping: { status: "UNKNOWN" },
    },
    trust: {
      authorization: { status: "VERIFIED" },
      provenance: { status: "VERIFIED" },
      imageRights: { status: "UNKNOWN" },
    },
    demand: {},
    economics: {},
    riskFlags: [],
    evidenceRefs: [],
  });

  assert.deepEqual(completeness, {
    criticalKnown: 4,
    criticalTotal: 6,
    pct: 67,
  });
});

test("storefront never adds affiliate-referral products directly to Acre Era cart", async () => {
  for (const path of [
    "../src/components/home-client.tsx",
    "../src/components/shop-client.tsx",
    "../src/components/product-detail-client.tsx",
  ]) {
    const source = await readFile(new URL(path, import.meta.url), "utf8");
    assert.match(source, /AFFILIATE_REFERRAL/);
  }

  const detail = await readFile(
    new URL("../src/components/product-detail-client.tsx", import.meta.url),
    "utf8"
  );
  assert.match(detail, /\/api\/outbound\//);
  assert.match(detail, /Acre Era may earn a commission/);
});

test("migration seeds new intelligence watchers paused with zero budget", async () => {
  const migration = await readFile(
    new URL("../drizzle/0009_authorized_commerce_watchtower_r2.sql", import.meta.url),
    "utf8"
  );

  assert.match(migration, /CREATE TABLE IF NOT EXISTS watch_candidate_snapshots/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS outbound_referral_clicks/);
  assert.match(migration, /consumer-electronics-devices-watch/);
  assert.match(migration, /brand-fashion-wholesale-watch/);
  assert.match(migration, /luxury-authenticity-watch/);
  assert.match(migration, /affiliate-commerce-watch/);
  assert.match(migration, /product-economics-watch/);
  assert.match(migration, /product-safety-recall-watch/);
  assert.match(migration, /brand-authorization-watch/);
  assert.match(migration, /'PAUSED'/);
});


test("affiliate feed importer is rights-gated and draft-only", async () => {
  const source = await readFile(
    new URL("../src/app/api/admin/affiliate-feed/import/route.ts", import.meta.url),
    "utf8"
  );

  assert.match(source, /programApproved !== true/);
  assert.match(source, /imageRightsConfirmed !== true/);
  assert.match(source, /programEvidenceRef/);
  assert.match(source, /rightsEvidenceRef/);
  assert.match(source, /status: "draft"/);
  assert.match(source, /DRAFT_ONLY_NO_AUTO_PUBLISH/);
  assert.match(source, /authorizationState: "AFFILIATE_APPROVED"/);
  assert.match(source, /source: feedSource/);
  assert.match(source, /feedContractVersion: "AFFILIATE_FEED_CANDIDATE_R0"/);
  assert.doesNotMatch(source, /source: "AWIN_PRODUCT_FEED"/);
  assert.match(source, /commissionGroup/);
  assert.match(source, /if \(!externalProductId \|\| !advertiserId/);
  assert.match(source, /slugPart\(advertiserId\)/);

  const component = await readFile(
    new URL("../src/components/admin/awin-feed-preview.tsx", import.meta.url),
    "utf8"
  );
  assert.match(component, /productId: string; name: string; merchantId: string; merchantName: string/);
  assert.match(component, /feedSource: "AWIN_PRODUCT_FEED"/);
  assert.match(component, /JSON\.stringify\(\[candidate\.merchantId, candidate\.productId\]\)/);
  assert.match(component, /selectedIds\.includes\(candidateIdentity\(item\)\)/);
  assert.match(source, /PRODUCT_ALREADY_EXISTS/);
  assert.match(source, /No existing catalog record was changed/);
  assert.doesNotMatch(source, /\.update\(products\)/);
  assert.doesNotMatch(source, /status: "active"/);
});


test("Partner Market has its own curation and archive surfaces", async () => {
  const market = await readFile(
    new URL("../src/app/partners/page.tsx", import.meta.url),
    "utf8"
  );
  const archive = await readFile(
    new URL("../src/app/partners/archive/page.tsx", import.meta.url),
    "utf8"
  );
  const client = await readFile(
    new URL("../src/components/partner-market-client.tsx", import.meta.url),
    "utf8"
  );
  const migration = await readFile(
    new URL("../drizzle/0010_partner_market_curations.sql", import.meta.url),
    "utf8"
  );

  assert.match(market, /AFFILIATE_REFERRAL/);
  assert.match(market, /partnerCollections/);
  assert.match(archive, /partner_collection|partnerCollection/i);
  assert.match(client, /Buy from partner/);
  assert.match(client, /Acre Era may earn a commission/);
  assert.match(client, /\/partners\/archive/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS partner_collections/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS partner_collection_products/);
});


test("affiliate company directory includes new outdoor, home and specialist electronics doors without granting feed approval", () => {
  const bySlug = new Map(AFFILIATE_PROGRAMS.map((program) => [program.slug, program]));
  for (const slug of ["bass-pro-shops", "tractor-supply", "ace-hardware", "bh-photo-video"]) {
    const program = bySlug.get(slug);
    assert.ok(program, slug);
    assert.equal(program?.priority, "APPLY_FIRST");
    assert.match(program?.caution || "", /Directory entry only/i);
    assert.match(program?.caution || "", /feed|tracking-link/i);
  }
  assert.ok(bySlug.get("tractor-supply")?.categories.includes("OUTDOORS"));
  assert.ok(bySlug.get("ace-hardware")?.categories.includes("HOME"));
  assert.ok(bySlug.get("bh-photo-video")?.categories.includes("ELECTRONICS"));
});


test("affiliate feed contract keeps source provenance provider-bound and fails closed for unadapted networks", () => {
  assert.equal(affiliateFeedSourceForProvider("awin-affiliate"), "AWIN_PRODUCT_FEED");
  assert.equal(isDeclaredAffiliateFeedSource("awin-affiliate", "AWIN_PRODUCT_FEED"), true);
  assert.equal(isDeclaredAffiliateFeedSource("awin-affiliate", "IMPACT_PRODUCT_FEED"), false);
  assert.equal(affiliateFeedSourceForProvider("impact-affiliate"), null);
  assert.equal(isDeclaredAffiliateFeedSource("impact-affiliate", "IMPACT_PRODUCT_FEED"), false);
  assert.equal(affiliateFeedSourceForProvider("partnerize-affiliate"), null);
});
