/**
 * Provider-neutral contract for normalized affiliate product candidates.
 *
 * Network adapters must map their raw feed rows into this shape before the
 * admin review/staging boundary. This contract does not grant feed access,
 * program approval, tracking-link validity, or image rights.
 */
export type AffiliateFeedAvailability = "IN_STOCK" | "OUT_OF_STOCK" | "UNKNOWN";

export type AffiliateFeedCandidate = {
  providerSlug: string;
  externalProductId: string;
  sellerId: string;
  sellerName: string;
  title: string;
  description: string;
  price: number;
  currency: string;
  category: string;
  productPageUrl: string | null;
  trackingUrl: string;
  imageUrl: string | null;
  availability: AffiliateFeedAvailability;
  observedAt: string | null;
  deliveryCost: string | null;
  deliveryTime: string | null;
  brandName: string | null;
  commissionGroup: string | null;
};

/**
 * Only providers with a reviewed adapter and known tracking provenance are
 * mapped here. Adding a company to the discovery directory is not sufficient.
 */
export const AFFILIATE_FEED_SOURCE_BY_PROVIDER = {
  "awin-affiliate": "AWIN_PRODUCT_FEED",
} as const;

export type AffiliateFeedSource =
  (typeof AFFILIATE_FEED_SOURCE_BY_PROVIDER)[keyof typeof AFFILIATE_FEED_SOURCE_BY_PROVIDER];

export function affiliateFeedSourceForProvider(providerSlug: string): AffiliateFeedSource | null {
  return AFFILIATE_FEED_SOURCE_BY_PROVIDER[
    providerSlug as keyof typeof AFFILIATE_FEED_SOURCE_BY_PROVIDER
  ] ?? null;
}

export function isDeclaredAffiliateFeedSource(
  providerSlug: string,
  declaredSource: string
): declaredSource is AffiliateFeedSource {
  const expected = affiliateFeedSourceForProvider(providerSlug);
  return expected !== null && declaredSource === expected;
}
