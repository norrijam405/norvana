import assert from "node:assert/strict";
import { test } from "node:test";
import { previewAwinProductFeed } from "../src/lib/awin/product-feed.ts";
import { parseAwinFeedList } from "../src/lib/awin/feed-list.ts";
const header = "product_id,product_name,price,currency,deep_link,aw_deep_link,image_url,in_stock,is_for_sale,merchant_category,delivery_cost,delivery_time,description";
const advertiser = { advertiserId: "77", advertiserName: "Good Home" };
test("accepts documented Awin publisher columns with advertiser context", () => {
  const csv = header + '\n123,Oak Storage Basket,29.99,USD,https://merchant.example/basket,https://www.awin1.com/cread.php?awinmid=77,https://cdn.example/basket.jpg,1,1,Home Decor,4.99,2-4 days,"Handwoven, natural finish"';
  const result = previewAwinProductFeed(csv, 100, advertiser);
  assert.equal(result.totalRows, 1); assert.equal(result.candidateCount, 1);
  assert.equal(result.candidates[0].eligibleForReview, true);
  assert.equal(result.candidates[0].merchantId, "77");
  assert.equal(result.candidates[0].merchantName, "Good Home");
  assert.equal(result.candidates[0].description, "Handwoven, natural finish");
  assert.equal(result.candidates[0].availability, "IN_STOCK");
});
test("holds feed rows whose advertiser identity differs from the selected advertiser", () => {
  const csv = "product_id,product_name,price,currency,deep_link,aw_deep_link,image_url,in_stock,merchant_id\\n123,Oak Basket,29.99,USD,https://merchant.example/item,https://www.awin1.com/cread.php?awinmid=88,https://cdn.example/item.jpg,1,88";
  const result = previewAwinProductFeed(csv, 100, advertiser);
  assert.equal(result.candidates[0].merchantId, "88");
  assert.equal(result.candidates[0].eligibleForReview, false);
  assert.ok(result.candidates[0].reviewReasons.includes("Advertiser identity does not match the selected advertiser"));
});
test("accepts publisher stock_status and stock_quantity aliases", () => {
  const csv = header.replace("in_stock", "stock_status").replace("is_for_sale", "stock_quantity") + '\n123,Oak Basket,29.99,USD,https://merchant.example/item,https://www.awin1.com/cread.php?awinmid=77,https://cdn.example/basket.jpg,available,14,Home Decor,,,';
  const result = previewAwinProductFeed(csv, 100, advertiser);
  assert.equal(result.candidates[0].availability, "IN_STOCK");
});
test("accepts documented legacy awin XML-mapped CSV column names", () => {
  const csv = "product_id,product_name,price,currency,deep_link,aw_deep_link,large_image,instock,forsale,merchant_category\n123,Oak Basket,29.99,USD,https://merchant.example/item,https://www.awin1.com/cread.php?awinmid=77,https://cdn.example/item.jpg,1,1,Home";
  const result = previewAwinProductFeed(csv, 100, advertiser);
  assert.equal(result.candidates[0].eligibleForReview, true);
});
test("does not invent advertiser identity when feed and operator context omit it", () => {
  const csv = header + '\n123,Oak Basket,29.99,USD,https://awin.example/track,https://cdn.example/item.jpg,1,1,Home,,,,';
  const result = previewAwinProductFeed(csv);
  assert.equal(result.candidateCount, 0);
  assert.equal(result.rejectedCount, 1);
});
test("blank Awin in_stock means unavailable and remains held", () => {
  const csv = header + '\n123,Oak Basket,29.99,USD,https://awin.example/track,https://cdn.example/item.jpg,,,,,,,';
  const result = previewAwinProductFeed(csv, 100, advertiser);
  assert.equal(result.candidates[0].availability, "OUT_OF_STOCK"); assert.equal(result.candidates[0].eligibleForReview, false);
});
test("non-USD feeds are not eligible for US-first review", () => {
  const csv = header + '\n123,Oak Basket,29.99,GBP,https://awin.example/track,https://cdn.example/item.jpg,1,1,Home,,,,';
  const result = previewAwinProductFeed(csv, 100, advertiser);
  assert.equal(result.candidates[0].eligibleForReview, false);
  assert.ok(result.candidates[0].reviewReasons.includes("Only USD product feeds are eligible for this US-first review"));
});
test("restricted categories are held even when stock and links are present", () => {
  const csv = header + '\n123,Herbal Supplement,19.99,USD,https://awin.example/track,https://cdn.example/item.jpg,1,1,Supplements,,,,';
  const result = previewAwinProductFeed(csv, 100, advertiser);
  assert.equal(result.candidates[0].eligibleForReview, false); assert.ok(result.candidates[0].reviewReasons.some((v) => v.includes("restricted")));
});
test("unsafe tracking URLs are not eligible", () => {
  const csv = header + '\n123,Oak Basket,29.99,USD,http://awin.example/track,,https://cdn.example/item.jpg,1,1,Home,,,,';
  const result = previewAwinProductFeed(csv, 100, advertiser);
  assert.equal(result.candidateCount, 0); assert.equal(result.rejectedCount, 1);
});
test("handles BOM, quoted commas, and duplicate product identity", () => {
  const row = '123,"Basket, Large",29.99,USD,https://awin.example/track,https://cdn.example/item.jpg,1,1,Home,,,,';
  const result = previewAwinProductFeed("\uFEFF" + header + "\n" + row + "\n" + row, 100, advertiser);
  assert.equal(result.candidates.length, 2); assert.equal(result.candidates[1].eligibleForReview, false);
  assert.ok(result.candidates[1].reviewReasons.includes("Duplicate product identity in this feed"));
});
test("fails closed on oversized, malformed, duplicate-header, and wrong-schema feeds", () => {
  assert.throws(() => previewAwinProductFeed(""), /non-empty/);
  assert.throws(() => previewAwinProductFeed("x".repeat(2_000_001)), /too large/);
  assert.throws(() => previewAwinProductFeed('"broken,1,USD,https://awin.example'), /unclosed/);
  assert.throws(() => previewAwinProductFeed("product_id,product_id\na,b"), /duplicate column headers/);
  assert.throws(() => previewAwinProductFeed("wrong,headers\na,b"), /missing required columns/);
});

test("accepts Awin pipe-delimited publisher exports", () => {
  const csv = "product_id|product_name|price|currency|deep_link|aw_deep_link|image_url|in_stock|is_for_sale|merchant_category\n123|Oak Basket|29.99|USD|https://merchant.example/item|https://www.awin1.com/cread.php?awinmid=77|https://cdn.example/item.jpg|1|1|Home";
  const result = previewAwinProductFeed(csv, 100, advertiser);
  assert.equal(result.candidateCount, 1);
  assert.equal(result.candidates[0].eligibleForReview, true);
});
test("Awin blank in_stock field is treated as unavailable when the column exists", () => {
  const csv = "product_id,product_name,price,currency,deep_link,image_url,in_stock\n123,Oak Basket,29.99,USD,https://awin.example/track,https://cdn.example/item.jpg,";
  const result = previewAwinProductFeed(csv, 100, advertiser);
  assert.equal(result.candidates[0].availability, "OUT_OF_STOCK");
  assert.equal(result.candidates[0].eligibleForReview, false);
});
test("does not treat is_for_sale as proof of inventory", () => {
  const csv = "product_id,product_name,price,currency,deep_link,image_url,is_for_sale\n123,Oak Basket,29.99,USD,https://awin.example/track,https://cdn.example/item.jpg,1";
  const result = previewAwinProductFeed(csv, 100, advertiser);
  assert.equal(result.candidates[0].availability, "UNKNOWN");
});
test("accepts a feed with blank currency only when programme currency is supplied", () => {
  const csv = "product_id,product_name,price,deep_link,aw_deep_link,image_url,in_stock\n123,Oak Basket,29.99,https://merchant.example/item,https://www.awin1.com/cread.php?awinmid=77,https://cdn.example/item.jpg,1";
  const held = previewAwinProductFeed(csv, 100, advertiser);
  assert.equal(held.candidates[0].eligibleForReview, false);
  const reviewed = previewAwinProductFeed(csv, 100, {...advertiser, advertiserCurrency:"USD"});
  assert.equal(reviewed.candidates[0].eligibleForReview, true);
});

test("parses Awin pipe-delimited feed exports", () => {
  const csv = "product_id|product_name|price|currency|deep_link|aw_deep_link|image_url|in_stock|is_for_sale|merchant_category\n123|Oak Basket|29.99|USD|https://merchant.example/item|https://www.awin1.com/cread.php?awinmid=77|https://cdn.example/item.jpg|1|1|Home";
  const result = previewAwinProductFeed(csv, 100, advertiser);
  assert.equal(result.candidateCount, 1);
  assert.equal(result.candidates[0].eligibleForReview, true);
});
test("uses Awin stock semantics: blank/zero means out, any non-zero text means in", () => {
  const base = "product_id,product_name,price,currency,deep_link,image_url,in_stock\n";
  const blank = previewAwinProductFeed(base + "1,Basket,20,USD,https://awin.example/a,https://cdn.example/a.jpg,",100,advertiser);
  const zero = previewAwinProductFeed(base + "2,Basket,20,USD,https://awin.example/a,https://cdn.example/a.jpg,0",100,advertiser);
  const textual = previewAwinProductFeed(base + "3,Basket,20,USD,https://awin.example/a,https://cdn.example/a.jpg,yes-ish",100,advertiser);
  assert.equal(blank.candidates[0].availability,"OUT_OF_STOCK");
  assert.equal(zero.candidates[0].availability,"OUT_OF_STOCK");
  assert.equal(textual.candidates[0].availability,"IN_STOCK");
});
test("is_for_sale alone never proves inventory availability", () => {
  const csv = "product_id,product_name,price,currency,deep_link,image_url,is_for_sale\n123,Basket,20,USD,https://awin.example/a,https://cdn.example/a.jpg,1";
  const result = previewAwinProductFeed(csv,100,advertiser);
  assert.equal(result.candidates[0].availability,"UNKNOWN");
});
test("accepts missing feed currency only with explicit programme currency override", () => {
  const csv = "product_id,product_name,price,deep_link,aw_deep_link,image_url,in_stock\n123,Basket,20,https://merchant.example/item,https://www.awin1.com/cread.php?awinmid=77,https://cdn.example/a.jpg,1";
  assert.equal(previewAwinProductFeed(csv,100,advertiser).candidates[0].eligibleForReview,false);
  assert.equal(previewAwinProductFeed(csv,100,{...advertiser,advertiserCurrency:"USD"}).candidates[0].eligibleForReview,true);
});
test("parses Awin feed-list metadata without returning private download URLs", () => {
  const csv = "Advertiser ID,Advertiser Name,Primary Region,Membership Status,Datafeed Format,Feed ID,Feed Name,Language,Vertical,Last Imported,Last Checked,No of products,URL\n85793,Home & Garden Co,US,active,Awin,94888,Home feed,English,Home,2026-12-01 10:00:00,2026-12-02 10:00:00,1250,https://productdata.awin.com/datafeed/download/apikey/SECRET_TOKEN";
  const result = parseAwinFeedList(csv);
  assert.equal(result.length,1);
  assert.equal(result[0].advertiserName,"Home & Garden Co");
  assert.equal(result[0].joined,true);
  assert.equal(result[0].usRegion,true);
  assert.equal(result[0].awinFormat,true);
  assert.equal(result[0].productCount,1250);
  assert.equal(JSON.stringify(result).includes("SECRET_TOKEN"),false);
});
test("parses Awin feed-list positional rows and excludes Google feeds from Awin-format flag", () => {
  const csv = "85793,Home Co,US,active,Google,94888,Home feed,English,Home,2026-12-01,2026-12-02,900,https://productdata.awin.com/apikey/SECRET";
  const result = parseAwinFeedList(csv);
  assert.equal(result.length,1);
  assert.equal(result[0].joined,true);
  assert.equal(result[0].awinFormat,false);
  assert.equal(JSON.stringify(result).includes("SECRET"),false);
});
test("supports semicolon and quoted delimiters in Awin feed-list CSV", () => {
  const csv = 'Advertiser ID;Advertiser Name;Primary Region;Membership Status;Datafeed Format;Feed ID;Feed Name;Language;Vertical;Last Imported;Last Checked;No of products;URL\n85793;"Home; Garden, Co";US;active;Awin;94888;Home;English;Home;2026-12-01;2026-12-02;1250;https://productdata.awin.com/apikey/SECRET';
  const result = parseAwinFeedList(csv);
  assert.equal(result[0].advertiserName,"Home; Garden, Co");
  assert.equal(JSON.stringify(result).includes("SECRET"),false);
});

test("rejects Awin product IDs with control characters or over 75 characters", () => {
  const header = "product_id,product_name,price,currency,deep_link,image_url,in_stock\n";
  const control = previewAwinProductFeed(header + "bad" + String.fromCharCode(1) + "id,Basket,20,USD,https://awin.example/a,https://cdn.example/a.jpg,1",100,advertiser);
  const tooLong = previewAwinProductFeed(header + "x".repeat(76) + ",Basket,20,USD,https://awin.example/a,https://cdn.example/a.jpg,1",100,advertiser);
  assert.equal(control.candidates[0].eligibleForReview,false);
  assert.equal(tooLong.candidates[0].eligibleForReview,false);
});

test("prefers Awin aw_deep_link over untracked direct product link", () => {
  const csv = "product_id,product_name,price,currency,deep_link,aw_deep_link,image_url,in_stock\n123,Basket,20,USD,https://merchant.example/item,https://www.awin1.com/cread.php?awinmid=77,https://cdn.example/item.jpg,1";
  const result = previewAwinProductFeed(csv,100,advertiser);
  assert.equal(result.candidates[0].productUrl,"https://www.awin1.com/cread.php?awinmid=77");
  assert.equal(result.candidates[0].previewUrl,"https://merchant.example/item");
  assert.equal(result.candidates[0].trackingLinkVerified,true);
  assert.equal(result.candidates[0].eligibleForReview,true);
});
test("holds direct merchant links without publisher tracking URL", () => {
  const csv = "product_id,product_name,price,currency,deep_link,image_url,in_stock\n123,Basket,20,USD,https://merchant.example/item,https://cdn.example/item.jpg,1";
  const result = previewAwinProductFeed(csv,100,advertiser);
  assert.equal(result.candidates[0].trackingLinkVerified,false);
  assert.equal(result.candidates[0].eligibleForReview,false);
  assert.ok(result.candidates[0].reviewReasons.some((reason) => reason.includes("aw_deep_link")));
});
test("holds fake publisher tracking links outside approved Awin tracking hosts", () => {
  const csv = "product_id,product_name,price,currency,deep_link,aw_deep_link,image_url,in_stock\n123,Basket,20,USD,https://merchant.example/item,https://fake.example/track,https://cdn.example/item.jpg,1";
  const result = previewAwinProductFeed(csv,100,advertiser);
  assert.equal(result.candidates[0].trackingLinkVerified,false);
  assert.equal(result.candidates[0].eligibleForReview,false);
});
