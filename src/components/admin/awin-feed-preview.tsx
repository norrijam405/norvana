"use client";
import { useState } from "react";
type Candidate = {
  productId: string; name: string; merchantId: string; merchantName: string; price: number; currency: string;
  category: string; productUrl: string; previewUrl: string | null; trackingLinkVerified: boolean;
  imageUrl: string | null; availability: "IN_STOCK" | "OUT_OF_STOCK" | "UNKNOWN";
  eligibleForReview: boolean; reviewReasons: string[]; deliveryCost: string | null;
  deliveryTime: string | null; lastUpdated: string | null; brandName: string | null;
  commissionGroup: string | null; description: string;
};
function candidateIdentity(candidate: Candidate) {
  return JSON.stringify([candidate.merchantId, candidate.productId]);
}
type Preview = { totalRows: number; candidateCount: number; rejectedCount: number; candidates: Candidate[]; disclaimer: string; imported: false; staged: false; published: false; };
type FeedContext = { advertiserId: string; advertiserName: string; feedId: string; feedName: string; region: string; };
type StageResult = { name: string; ok: boolean; detail: string; };
export function AwinFeedPreview({ advertiserId, advertiserName, feedId, feedName, region }: FeedContext) {
  const [busy, setBusy] = useState(false); const [staging, setStaging] = useState(false);
  const [message, setMessage] = useState(""); const [preview, setPreview] = useState<Preview | null>(null);
  const [advertiserCurrency, setAdvertiserCurrency] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [programApproved, setProgramApproved] = useState(false);
  const [imageRightsConfirmed, setImageRightsConfirmed] = useState(false);
  const [programEvidenceRef, setProgramEvidenceRef] = useState("");
  const [rightsEvidenceRef, setRightsEvidenceRef] = useState("");
  const [stageResults, setStageResults] = useState<StageResult[]>([]);
  async function handleFile(file?: File) {
    if (!file) return; setPreview(null); setMessage(""); setSelectedIds([]); setStageResults([]);
    if (!file.name.toLowerCase().endsWith(".csv")) { setMessage("Choose the product CSV downloaded from Awin. Never upload the master feed-list file here."); return; }
    if (file.size > 2_000_000) { setMessage("This file is over 2 MB. Filter the feed in Awin and export a smaller selection."); return; }
    setBusy(true);
    try {
      const csvText = await file.text();
      const response = await fetch("/api/admin/awin/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ csvText, advertiserId, advertiserName, advertiserCurrency }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Awin feed preview failed.");
      setPreview(body as Preview);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Awin feed preview failed."); }
    finally { setBusy(false); }
  }
  const MAX_DRAFT_BATCH = 20;
  function toggleSelected(productId: string, checked: boolean) {
    setSelectedIds((current) => {
      if (!checked) return current.filter((id) => id !== productId);
      if (current.includes(productId) || current.length >= MAX_DRAFT_BATCH) return current;
      return [...current, productId];
    });
  }
  async function stageSelected() {
    if (!preview || !selectedIds.length) { setMessage("Select at least one qualified product first."); return; }
    if (!programApproved || !imageRightsConfirmed || !programEvidenceRef.trim() || !rightsEvidenceRef.trim()) {
      setMessage("Confirm advertiser-program approval and image rights, then provide both evidence references before staging.");
      return;
    }
    const chosen = preview.candidates.filter((item) => selectedIds.includes(candidateIdentity(item)) && item.eligibleForReview && item.trackingLinkVerified).slice(0, MAX_DRAFT_BATCH);
    if (!chosen.length) { setMessage("No selected products have verified stock, a publisher tracking link, and complete feed data."); return; }
    setStaging(true); setMessage(""); setStageResults([]);
    const results: StageResult[] = [];
    for (const item of chosen) {
      try {
        const response = await fetch("/api/admin/affiliate-feed/import", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({
            providerSlug: "awin-affiliate", feedSource: "AWIN_PRODUCT_FEED", externalProductId: item.productId, name: item.name,
            description: item.description, externalSellerName: item.merchantName,
            destinationUrl: item.productUrl, imageUrl: item.imageUrl || "",
            rightsEvidenceRef: rightsEvidenceRef.trim(), programEvidenceRef: programEvidenceRef.trim(),
            priceObservedAt: item.lastUpdated || "", price: item.price,
            programApproved, imageRightsConfirmed, affiliateNetwork: "Awin",
            affiliateProgram: advertiserName, niche: item.category || "affiliate",
            tags: [item.category, item.brandName || "", "Awin"].filter(Boolean),
            advertiserId: item.merchantId, feedId, feedName, region, stockState: item.availability,
            deliveryCost: item.deliveryCost || "", deliveryTime: item.deliveryTime || "",
            commissionGroup: item.commissionGroup || "", lastUpdated: item.lastUpdated || "",
            brandName: item.brandName || "",
          }),
        });
        const body = await response.json().catch(() => ({}));
        results.push({ name: item.name, ok: response.ok, detail: response.ok ? "Saved as draft · product #" + body.productId : (body.error || "Draft staging failed.") });
      } catch (error) { results.push({ name: item.name, ok: false, detail: error instanceof Error ? error.message : "Draft staging failed." }); }
    }
    setStageResults(results); setStaging(false);
    setSelectedIds([]);
  }
  const eligibleCount = preview?.candidates.filter((item) => item.eligibleForReview && item.trackingLinkVerified).length || 0;
  return <section id="awin-feed-intake" className="mt-6 rounded-[2rem] border border-emerald-300/15 bg-white/[0.035] p-6 md:p-8">
    <div className="flex flex-wrap items-start justify-between gap-4"><div>
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-200">Affiliate inventory · Awin</p>
      <h2 className="mt-2 font-display text-2xl font-black">Preview and stage qualified Finds</h2>
      <p className="mt-3 max-w-3xl text-sm leading-6 text-white/55">Upload one advertiser's product CSV. We require Awin's publisher-specific tracking link before a referral can be staged. Direct product URLs alone do not earn tracked commission.</p>
    </div></div>
    <div className="mt-5 grid gap-3 md:grid-cols-2">
      <div className="rounded-xl border border-white/10 bg-black/20 px-4 py-3 text-xs text-white/55 md:col-span-2">Selected advertiser: <strong className="text-white">{advertiserName || "Not selected"}</strong> · ID {advertiserId || "—"} · Feed {feedId || "—"} · {region || "Region unknown"}</div>
      <label className="text-xs text-white/55">Programme currency override <input value={advertiserCurrency} onChange={(event) => setAdvertiserCurrency(event.target.value.toUpperCase().slice(0,3))} maxLength={3} placeholder="Only if feed currency is blank (e.g. USD)" className="mt-2 w-full rounded-xl border border-white/15 bg-black/30 px-3 py-3 text-sm text-white outline-none focus:border-emerald-300/50" /></label>
    </div>
    <div className="mt-4 flex flex-wrap items-center gap-3"><label className="cursor-pointer rounded-xl bg-emerald-700 px-5 py-3 text-sm font-bold text-white hover:bg-emerald-600">
      {busy ? "Reading feed…" : "Upload Awin product CSV"}<input type="file" accept=".csv,text/csv" className="sr-only" disabled={busy} onChange={(event) => void handleFile(event.target.files?.[0])} />
    </label><p className="text-xs text-white/40">Choose one advertiser and include aw_deep_link, price, currency, image_url, and in_stock.</p></div>
    {message ? <p role="alert" className="mt-4 text-sm text-rose-200">{message}</p> : null}
    {preview ? <div className="mt-5 space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-white/10 bg-black/20 p-4"><p className="text-xs text-white/45">Feed rows</p><p className="mt-1 text-2xl font-bold">{preview.totalRows}</p></div>
        <div className="rounded-xl border border-white/10 bg-black/20 p-4"><p className="text-xs text-white/45">Candidates parsed</p><p className="mt-1 text-2xl font-bold">{preview.candidateCount}</p></div>
        <div className="rounded-xl border border-white/10 bg-black/20 p-4"><p className="text-xs text-white/45">Qualified for draft selection</p><p className="mt-1 text-2xl font-bold">{eligibleCount}</p></div>
      </div>
      {preview.candidates.slice(0, 100).map((candidate) => <article key={candidateIdentity(candidate)} className="rounded-xl border border-white/10 bg-black/20 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">{candidate.eligibleForReview && candidate.trackingLinkVerified ? <input aria-label={"Select " + candidate.name} type="checkbox" checked={selectedIds.includes(candidateIdentity(candidate))} disabled={!selectedIds.includes(candidateIdentity(candidate)) && selectedIds.length >= MAX_DRAFT_BATCH} onChange={(event) => toggleSelected(candidateIdentity(candidate),event.target.checked)} className="mt-1 h-4 w-4 accent-emerald-500 disabled:opacity-30"/> : <span className="mt-1 h-4 w-4"/>}
            <div><p className="font-semibold">{candidate.name}</p><p className="mt-1 text-xs text-white/45">{candidate.merchantName} · {candidate.brandName || candidate.category || "Uncategorized"} · {candidate.productId}</p><p className="mt-1 text-xs text-white/35">{candidate.commissionGroup ? "Commission group: " + candidate.commissionGroup + " · " : ""}{candidate.deliveryTime ? "Delivery: " + candidate.deliveryTime : "Delivery time not supplied"}</p></div>
          </div>
          <span className={candidate.eligibleForReview && candidate.trackingLinkVerified ? "rounded-full border border-emerald-300/30 px-3 py-1 text-xs text-emerald-200" : "rounded-full border border-amber-300/30 px-3 py-1 text-xs text-amber-200"}>{candidate.eligibleForReview && candidate.trackingLinkVerified ? "READY FOR DRAFT REVIEW" : candidate.trackingLinkVerified ? candidate.availability : "TRACKING LINK / DATA HOLD"}</span>
        </div>
        <p className="mt-2 text-sm">${candidate.price.toFixed(2)} {candidate.currency}{candidate.deliveryCost ? " · Delivery " + candidate.deliveryCost : ""}</p>
        {!candidate.eligibleForReview || !candidate.trackingLinkVerified ? <p className="mt-1 text-xs text-amber-100/70">{candidate.reviewReasons.join(" · ")}</p> : null}
        {candidate.previewUrl ? <a className="mt-2 inline-block text-xs text-indigo-200 underline" href={candidate.previewUrl} target="_blank" rel="noreferrer">Open merchant product page (no affiliate tracking click)</a> : <p className="mt-2 text-xs text-white/35">No separate merchant preview URL supplied.</p>}
      </article>)}
      {eligibleCount ? <section className="mt-5 rounded-2xl border border-amber-300/20 bg-amber-300/[0.04] p-4">
        <p className="font-semibold text-amber-100">Required before draft staging</p>
        <p className="mt-1 text-xs leading-5 text-white/55">These confirmations are required by the existing affiliate importer. Staging creates private draft products only; it does not publish them or create orders.</p>
        <p className="mt-2 text-xs text-amber-100/80">Safety cap: no more than {MAX_DRAFT_BATCH} products can be staged in one batch. Review a small batch before starting another.</p>
        <label className="mt-3 flex items-start gap-2 text-sm text-white/75"><input type="checkbox" checked={programApproved} onChange={(event) => setProgramApproved(event.target.checked)} className="mt-1 accent-emerald-500"/>I confirm Acre Era is approved for this advertiser programme and its terms permit this referral.</label>
        <label className="mt-3 flex items-start gap-2 text-sm text-white/75"><input type="checkbox" checked={imageRightsConfirmed} onChange={(event) => setImageRightsConfirmed(event.target.checked)} className="mt-1 accent-emerald-500"/>I confirm the programme permits use of the selected product image on Acre Era.</label>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <label className="text-xs text-white/55">Advertiser approval evidence reference<input value={programEvidenceRef} onChange={(event) => setProgramEvidenceRef(event.target.value)} maxLength={1500} placeholder="Awin approval / programme terms URL or internal reference" className="mt-2 w-full rounded-xl border border-white/15 bg-black/30 px-3 py-3 text-sm text-white"/></label>
          <label className="text-xs text-white/55">Image-use rights evidence reference<input value={rightsEvidenceRef} onChange={(event) => setRightsEvidenceRef(event.target.value)} maxLength={1500} placeholder="Awin image rights / programme terms URL or internal reference" className="mt-2 w-full rounded-xl border border-white/15 bg-black/30 px-3 py-3 text-sm text-white"/></label>
        </div>
        <button type="button" disabled={staging || !selectedIds.length} onClick={() => void stageSelected()} className="mt-4 rounded-xl bg-emerald-700 px-5 py-3 text-sm font-bold text-white disabled:opacity-40">{staging ? "Staging drafts…" : "Stage selected as private drafts (" + selectedIds.length + ")"}</button>
      </section> : null}
      {stageResults.length ? <section className="mt-4 space-y-2">{stageResults.map((result,i)=><div key={result.name+i} className="rounded-xl border border-white/10 bg-black/20 p-3"><p className="text-sm font-semibold">{result.name}</p><p className={result.ok ? "mt-1 text-xs text-emerald-200" : "mt-1 text-xs text-amber-200"}>{result.detail}</p></div>)}</section> : null}
      <p className="rounded-xl border border-amber-300/20 bg-amber-300/[0.05] p-4 text-xs leading-5 text-amber-100/80">{preview.disclaimer}</p>
      <p className="text-xs text-white/40">No automatic publishing. Draft products remain private until a separate human product-readiness and publish review.</p>
    </div> : null}
  </section>;
}
