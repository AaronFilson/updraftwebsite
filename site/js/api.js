import { config } from "./config.js";

// Hex SHA-256 of a request body. CloudFront signs requests to the Lambda functions (origin access
// control), and Lambda only accepts a signed POST when the client sends the body's hash in
// x-amz-content-sha256.
export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Fetches JSON from the shop API with short jittered retries on transient 429/5xx or network errors.
 * @param {string} path
 * @param {{ retries?: number, baseMs?: number }} [opts]
 */
export async function getJson(path, { retries = 2, baseMs = 250 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${config.apiBase}${path}`);
      if ((res.status !== 429 && res.status < 500) || attempt > retries) return res;
    } catch (err) {
      if (attempt > retries) throw err;
    }
    await new Promise((ok) => setTimeout(ok, baseMs * 2 ** (attempt - 1) * (0.5 + Math.random())));
  }
}

export async function postJson(path, data) {
  const body = JSON.stringify(data);
  return fetch(`${config.apiBase}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-amz-content-sha256": await sha256Hex(body) },
    body,
  });
}
