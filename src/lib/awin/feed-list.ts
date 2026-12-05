export type AwinFeedListEntry = {
  advertiserId: string;
  advertiserName: string;
  region: string;
  membershipStatus: string;
  datafeedFormat: string;
  feedId: string;
  feedName: string;
  language: string;
  vertical: string;
  lastImported: string;
  lastChecked: string;
  productCount: number | null;
  joined: boolean;
  usRegion: boolean;
  awinFormat: boolean;
};
function parseRows(input: string): string[][] {
  const first = input.split(/\r?\n/, 1)[0] || "";
  const delimiters = [",", ";", "|", "\t"];
  let delimiter = ",", best = -1;
  for (const candidate of delimiters) {
    let count = 0, quoted = false;
    for (let i = 0; i < first.length; i += 1) {
      if (first[i] === '"' && first[i + 1] === '"') { i += 1; continue; }
      if (first[i] === '"') quoted = !quoted;
      else if (!quoted && first[i] === candidate) count += 1;
    }
    if (count > best) { best = count; delimiter = candidate; }
  }
  const rows: string[][] = []; let row: string[] = []; let field = ""; let quoted = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') { field += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field.length === 0) quoted = true;
    else if (ch === delimiter) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i += 1;
      row.push(field); if (row.some((v) => v.trim())) rows.push(row);
      row = []; field = "";
    } else field += ch;
  }
  if (quoted) throw new Error("Awin feed list has an unclosed quoted field.");
  row.push(field); if (row.some((v) => v.trim())) rows.push(row);
  return rows;
}
function key(value: string): string { return value.toLowerCase().replace(/[^a-z0-9]/g, ""); }
function parseCount(value: string): number | null {
  const cleaned = value.replace(/[,\s]/g, "");
  return /^\d+$/.test(cleaned) ? Number(cleaned) : null;
}
/**
 * Parses Awin's feed-list export entirely in the caller's browser.
 * The download URL contains a data-feed credential and is deliberately
 * never returned, logged, or sent to the preview API.
 */
export function parseAwinFeedList(input: string): AwinFeedListEntry[] {
  if (!input.trim()) throw new Error("Choose a non-empty Awin feed-list CSV.");
  if (input.length > 2_000_000) throw new Error("Feed list is too large. Export a smaller CSV.");
  const rows = parseRows(input.replace(/^\uFEFF/, ""));
  if (!rows.length) throw new Error("Awin feed list is empty.");
  const headerKeys = rows[0].map(key);
  const hasHeader = headerKeys.some((h) => h === "advertiserid") && headerKeys.some((h) => h === "advertisername");
  const names = ["advertiserid","advertisername","primaryregion","membershipstatus","datafeedformat","feedid","feedname","language","vertical","lastimported","lastchecked","noofproducts","url"];
  const index = new Map((hasHeader ? headerKeys : names).map((name, i) => [name, i]));
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const get = (row: string[], name: string) => { const i = index.get(name); return i === undefined ? "" : (row[i] || "").trim(); };
  const result: AwinFeedListEntry[] = [];
  for (const row of dataRows) {
    const advertiserId = get(row, "advertiserid");
    const advertiserName = get(row, "advertisername");
    if (!advertiserId || !advertiserName) continue;
    const region = get(row, "primaryregion");
    const membershipStatus = get(row, "membershipstatus");
    const datafeedFormat = get(row, "datafeedformat");
    const feedName = get(row, "feedname");
    result.push({
      advertiserId, advertiserName, region, membershipStatus, datafeedFormat,
      feedId: get(row, "feedid"), feedName, language: get(row, "language"),
      vertical: get(row, "vertical"), lastImported: get(row, "lastimported"),
      lastChecked: get(row, "lastchecked"), productCount: parseCount(get(row, "noofproducts")),
      joined: /^active$/i.test(membershipStatus),
      usRegion: /^(us|usa|united states)$/i.test(region),
      awinFormat: /^awin$/i.test(datafeedFormat),
    });
  }
  if (!result.length) throw new Error("No Awin advertiser rows were recognized. Check that this is the Product Feed List CSV.");
  return result;
}
