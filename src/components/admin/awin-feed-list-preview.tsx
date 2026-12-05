"use client";
import { useState } from "react";
import { parseAwinFeedList, type AwinFeedListEntry } from "@/lib/awin/feed-list";
type Selection = { advertiserId: string; advertiserName: string; feedId: string; feedName: string; region: string };
export function AwinFeedListPreview({ onSelect }: { onSelect: (selection: Selection) => void }) {
  const [feeds, setFeeds] = useState<AwinFeedListEntry[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function handleFile(file?: File) {
    if (!file) return;
    setFeeds([]); setMessage("");
    if (!file.name.toLowerCase().endsWith(".csv")) { setMessage("Choose the Product Feed List CSV downloaded from Awin."); return; }
    if (file.size > 2_000_000) { setMessage("This file is over 2 MB. Export a smaller feed list."); return; }
    setBusy(true);
    try {
      const parsed = parseAwinFeedList(await file.text());
      setFeeds(parsed.sort((a,b) => Number(b.joined && b.usRegion && b.awinFormat) - Number(a.joined && a.usRegion && a.awinFormat) || (b.productCount ?? -1) - (a.productCount ?? -1)));
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not read the Awin feed list."); }
    finally { setBusy(false); }
  }
  const joined = feeds.filter((feed) => feed.joined).length;
  const usAwin = feeds.filter((feed) => feed.usRegion && feed.awinFormat).length;
  return <section id="awin-feed-discovery" className="mt-6 rounded-[2rem] border border-sky-300/15 bg-white/[0.035] p-6 md:p-8">
    <p className="text-xs font-semibold uppercase tracking-[0.18em] text-sky-200">Awin · advertiser discovery</p>
    <h2 className="mt-2 font-display text-2xl font-black">Find the best feeds before opening products</h2>
    <p className="mt-3 max-w-3xl text-sm leading-6 text-white/55">Upload the Product Feed List CSV from Awin. This file contains private feed-download URLs, so it is parsed only in this browser. We extract advertiser/feed metadata and never send, save, display, or log those URLs.</p>
    <div className="mt-4 flex flex-wrap items-center gap-3">
      <label className="cursor-pointer rounded-xl bg-sky-700 px-5 py-3 text-sm font-bold text-white hover:bg-sky-600">{busy ? "Reading locally…" : "Choose Awin feed list CSV"}<input type="file" accept=".csv,text/csv" className="sr-only" disabled={busy} onChange={(event) => void handleFile(event.target.files?.[0])}/></label>
      <a href="https://help.awin.com/developers/docs/downloading-a-list-of-your-product-feeds" target="_blank" rel="noreferrer" className="text-xs text-sky-200 underline">Awin instructions</a>
    </div>
    {message ? <p role="alert" className="mt-4 text-sm text-rose-200">{message}</p> : null}
    {feeds.length ? <div className="mt-5 space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-white/10 bg-black/20 p-4"><p className="text-xs text-white/45">Feeds found</p><p className="mt-1 text-2xl font-bold">{feeds.length}</p></div>
        <div className="rounded-xl border border-white/10 bg-black/20 p-4"><p className="text-xs text-white/45">Joined programmes</p><p className="mt-1 text-2xl font-bold">{joined}</p></div>
        <div className="rounded-xl border border-white/10 bg-black/20 p-4"><p className="text-xs text-white/45">US Awin-format feeds</p><p className="mt-1 text-2xl font-bold">{usAwin}</p></div>
      </div>
      <p className="text-xs text-white/40">Sorted by advertised product count. Product count does not mean all items are in stock or eligible to promote.</p>
      {feeds.slice(0, 50).map((feed) => <article key={feed.advertiserId + ":" + feed.feedId} className="rounded-xl border border-white/10 bg-black/20 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><p className="font-semibold">{feed.advertiserName}</p><p className="mt-1 text-xs text-white/45">Advertiser {feed.advertiserId} · Feed {feed.feedId || "—"} · {feed.region || "Region unknown"} · {feed.vertical || "General"}</p><p className="mt-1 text-xs text-white/40">{feed.productCount === null ? "Product count unknown" : feed.productCount.toLocaleString() + " products"} · {feed.datafeedFormat || "Format unknown"} · {feed.membershipStatus || "Membership unknown"}</p><p className="mt-1 text-xs text-white/35">Last imported: {feed.lastImported || "Not supplied"} · Last checked: {feed.lastChecked || "Not supplied"}</p></div>
          <div className="flex flex-col items-end gap-2"><span className={feed.joined ? "rounded-full border border-emerald-300/30 px-3 py-1 text-xs text-emerald-200" : "rounded-full border border-amber-300/30 px-3 py-1 text-xs text-amber-200"}>{feed.joined ? "JOINED" : "NOT CONFIRMED JOINED"}</span><button type="button" onClick={() => onSelect({advertiserId:feed.advertiserId,advertiserName:feed.advertiserName,feedId:feed.feedId,feedName:feed.feedName,region:feed.region})} className="rounded-lg bg-sky-700 px-3 py-2 text-xs font-semibold text-white hover:bg-sky-600">Use advertiser below</button></div>
        </div>
      </article>)}
      {feeds.length > 50 ? <p className="text-xs text-white/40">Showing the 50 largest feeds. Narrow the list in Awin to focus on a category.</p> : null}
    </div> : null}
  </section>;
}
