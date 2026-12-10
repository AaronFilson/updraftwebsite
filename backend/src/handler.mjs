// Lambda handler (Function URL, payload v2) for the shop, routing to the modules:
//   GET  /api/catalog   -> items for sale with live stock (catalog.mjs)
//   POST /api/quote     -> tax and total for a cart; nothing is created (checkout.mjs)
//   POST /api/checkout  -> order + authorise + stock re-check + charge (checkout.mjs)
//   POST /api/subscribe -> email signup into the Square customer directory (subscribe.mjs)
//   GET  /p/<item id>   -> the page for one piece, in the site's own shell (piece.mjs)
//   GET  /p/sitemap.xml  -> every piece's address, for search engines (piece.mjs)
//   GET  /p/feed.xml      -> Atom feed of available pieces, for RSS readers (piece.mjs)
//   GET  /p/merchant.xml  -> RSS 2.0 product feed for Google Merchant Center (piece.mjs)
//   GET  /p/pinterest.xml -> RSS 2.0 product feed for Pinterest Catalogs (piece.mjs)
// Each function serves only the routes in ROUTES (the template gives checkout its own function).
import { SquareError } from "square";
import { respond, clientIp } from "./http.mjs";
import { loadCatalog } from "./catalog.mjs";
import { quote, checkout, declineMessage } from "./checkout.mjs";
import { subscribe, _resetLimits as resetSubscribeLimits } from "./subscribe.mjs";
import { _resetSales } from "./stock.mjs";
import { piece, sitemap, feed, merchantFeed, pinterestFeed } from "./piece.mjs";

const routes = new Set((process.env.ROUTES ?? "catalog,quote,subscribe,checkout,piece").split(",").map((r) => r.trim()));
const posts = { "/api/quote": quote, "/api/checkout": checkout, "/api/subscribe": subscribe };

// A request body must be a JSON object. Anything else is the caller's mistake: answered 400 here so
// it is never logged as UNHANDLED, which would set off the alarm.
function readBody(event) {
  try {
    const body = JSON.parse(event.body ?? "{}");
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

export async function handler(event) {
  const method = event.requestContext?.http?.method ?? event.httpMethod;
  const path = event.rawPath ?? event.path;
  const route = path?.startsWith("/api/") ? path.slice(5) : "";
  const isRead = method === "GET" || method === "HEAD";
  const readReply = (res) => (method === "HEAD" ? { ...res, body: "" } : res);
  try {
    if (method === "OPTIONS") return respond(204, "");
    if (route && !routes.has(route)) return respond(404, { errors: ["Not found"] });
    if (isRead && path === "/api/catalog")
      return readReply(respond(200, { items: await loadCatalog() }, { "cache-control": "public, max-age=15" }));
    // Square ids are plain letters and digits: the path is passed on as sent (piece() checks it), never
    // decoded, since a malformed escape like /p/%E0 would throw and be answered as an unhandled error.
    if (isRead && routes.has("piece") && path === "/p/sitemap.xml") return readReply(await sitemap());
    if (isRead && routes.has("piece") && path === "/p/feed.xml") return readReply(await feed());
    if (isRead && routes.has("piece") && path === "/p/merchant.xml") return readReply(await merchantFeed());
    if (isRead && routes.has("piece") && path === "/p/pinterest.xml") return readReply(await pinterestFeed());
    if (isRead && routes.has("piece") && path?.startsWith("/p/")) return readReply(await piece(path.slice(3)));
    if (method === "POST" && posts[path]) {
      const body = readBody(event);
      if (!body) return respond(400, { errors: ["Bad request."] });
      return await posts[path](body, clientIp(event));
    }
    return respond(404, { errors: ["Not found"] });
  } catch (err) {
    if (err instanceof SquareError) {
      // Card problems are shown in plain words; anything else stays in the logs.
      const msgs = [...new Set((err.errors ?? []).filter((e) => e.category === "PAYMENT_METHOD_ERROR").map((e) => declineMessage(e.code)))];
      console.error("Square error", err.statusCode, JSON.stringify(err.errors));
      const fallback =
        path === "/api/subscribe"
          ? "Couldn't sign you up right now. Please try again later."
          : path === "/api/quote"
            ? "Couldn't look up tax right now."
            : "Payment could not be completed.";
      return respond(msgs.length ? 402 : 502, { errors: msgs.length ? msgs : [fallback] });
    }
    console.error("UNHANDLED", err);
    return respond(500, { errors: ["Something went wrong."] });
  }
}

// For tests: one place to reset per-instance memory.
export function _resetLimits() {
  resetSubscribeLimits();
  _resetSales();
}
export { _setSquare } from "./config.mjs";
export { clientIp } from "./http.mjs";
export { stockOf, soldLines, recordSale, applyRecentSales } from "./stock.mjs";
export { cleanNote, declineMessage } from "./checkout.mjs";
