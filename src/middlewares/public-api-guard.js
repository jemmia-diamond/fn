// Applied to every /public-api response.
//
// 1. X-Robots-Tag: noindex — robots.txt lets Googlebot read the product APIs so
//    it can render jemmia.vn pages, but the raw JSON must never be indexed.
// 2. Stock counts are capped at STOCK_CAP — the public JSON exposed exact
//    on-hand / available quantities per variant and per showroom. The website
//    only checks "> 0", ">= 1", "< 1" and ">= 2" (earrings are sold in pairs),
//    so a cap of 2 keeps every storefront check working without revealing
//    real inventory.

const STOCK_CAP = 2;
const STOCK_KEYS = new Set([
  "qty_onhand",
  "qty_available",
  "inventory_quantity",
  "available_quantity"
]);

export function capStockCounts(value) {
  if (Array.isArray(value)) return value.map(capStockCounts);
  if (value === null || typeof value !== "object") return value;

  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (STOCK_KEYS.has(key) && typeof item === "number") {
      result[key] = Math.min(item, STOCK_CAP);
    } else if (
      STOCK_KEYS.has(key) &&
      typeof item === "string" &&
      item.trim() !== "" &&
      !isNaN(Number(item))
    ) {
      result[key] = String(Math.min(Number(item), STOCK_CAP));
    } else {
      result[key] = capStockCounts(item);
    }
  }
  return result;
}

export default async (c, next) => {
  await next();

  c.res.headers.set("X-Robots-Tag", "noindex");

  const contentType = c.res.headers.get("Content-Type") || "";
  if (!contentType.includes("application/json")) return;

  // Only rewrite bodies that carry a stock field; everything else passes
  // through byte-for-byte.
  const body = await c.res.clone().text();
  if (![...STOCK_KEYS].some((key) => body.includes(`"${key}"`))) return;

  let capped = body;
  try {
    capped = JSON.stringify(capStockCounts(JSON.parse(body)));
  } catch {
    // Not valid JSON: pass the body through unchanged.
  }

  const headers = new Headers(c.res.headers);
  headers.delete("Content-Length");
  c.res = new Response(capped, {
    status: c.res.status,
    statusText: c.res.statusText,
    headers
  });
};
