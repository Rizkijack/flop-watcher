// http.mjs — fetch wrapper with timeout + 5xx retry/backoff.
//
// Layer 1 foundation: no knowledge of FLOP / Technocore / X. Just HTTP.
//
//  - Default timeout: 15s per attempt
//  - 5xx + network errors: retry 3 times with backoff 2s, 4s, 8s
//  - 4xx: final (no retry). Caller decides what to do with the body.
//  - 429: wait for X-Rate-Limit-Reset header (cap 30s), then retry once.
//  - fetchWithRetry / fetchText truncate the body to MAX_BODY_CHARS for log safety.
//  - fetchJson returns the FULL body (no truncation) because JSON.parse
//    needs every byte to succeed; the caller is expected to handle the body
//    size.

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 4;
const BACKOFF_MS = [2_000, 4_000, 8_000];
const MAX_BODY_CHARS = 1024;

/**
 * @typedef {Object} HttpResponse
 * @property {number} status
 * @property {string} body       Truncated to MAX_BODY_CHARS in text variants;
 *                               full body in fetchJson.
 * @property {object} headers
 * @property {boolean} ok        True iff 2xx.
 */

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function trunc(s, max = MAX_BODY_CHARS) {
  if (max === Infinity) return s;
  return s.length > max ? s.slice(0, max) + "...[truncated]" : s;
}

/**
 * Single fetch attempt with timeout.
 * @param {string} url
 * @param {RequestInit} opts
 * @param {number} timeoutMs
 * @returns {Promise<HttpResponse>}
 */
async function attempt(url, opts, timeoutMs) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...opts, signal: ac.signal });
    const body = await res.text();
    return {
      status: res.status,
      body: trunc(body),
      headers: Object.fromEntries(res.headers.entries()),
      ok: res.status >= 200 && res.status < 300,
    };
  } finally {
    clearTimeout(t);
  }
}

/**
 * Fetch with timeout + 5xx/429 retry/backoff. 4xx is final. Body truncated.
 *
 * @param {string} url
 * @param {RequestInit} [opts]
 * @param {{ timeoutMs?: number, attempts?: number }} [cfg]
 * @returns {Promise<HttpResponse>}
 */
export async function fetchWithRetry(url, opts = {}, cfg = {}) {
  const timeoutMs = cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const attempts = cfg.attempts ?? MAX_ATTEMPTS;
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await attempt(url, opts, timeoutMs);
      if (res.ok) return res;
      if (res.status === 429 && i === 0) {
        const reset = Number(res.headers["x-ratelimit-reset"] || 0);
        const waitMs =
          reset > 0 ? Math.min(reset * 1000 - Date.now(), 30_000) : BACKOFF_MS[0];
        await sleep(Math.max(0, waitMs));
        continue;
      }
      if (res.status >= 500 && i < attempts - 1) {
        await sleep(BACKOFF_MS[i] || BACKOFF_MS[BACKOFF_MS.length - 1]);
        continue;
      }
      return res;
    } catch (e) {
      lastErr = e;
      if (i < attempts - 1) {
        await sleep(BACKOFF_MS[i] || BACKOFF_MS[BACKOFF_MS.length - 1]);
        continue;
      }
      return {
        status: 0,
        body: trunc(String(e?.message || e)),
        headers: {},
        ok: false,
      };
    }
  }
  return {
    status: 0,
    body: trunc(String(lastErr?.message || "exhausted retries")),
    headers: {},
    ok: false,
  };
}

/**
 * fetchWithRetry that asserts JSON. Throws on non-JSON body. Returns the
 * FULL body (no truncation) so the caller can use it as parsed JSON.
 *
 * @template T
 * @param {string} url
 * @param {RequestInit} [opts]
 * @param {object} [cfg]
 * @returns {Promise<{ status: number, body: T, ok: boolean, headers: object }>}
 */
export async function fetchJson(url, opts = {}, cfg = {}) {
  // We use a custom attempt path so the body isn't truncated before parsing.
  const timeoutMs = cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const attempts = cfg.attempts ?? MAX_ATTEMPTS;
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), timeoutMs);
      let res;
      try {
        res = await fetch(url, { ...opts, signal: ac.signal });
      } finally {
        clearTimeout(t);
      }
      const headers = Object.fromEntries(res.headers.entries());
      const body = await res.text();
      const ok = res.status >= 200 && res.status < 300;
      if (!ok) {
        if (res.status === 429 && i === 0) {
          const reset = Number(headers["x-ratelimit-reset"] || 0);
          const waitMs =
            reset > 0
              ? Math.min(reset * 1000 - Date.now(), 30_000)
              : BACKOFF_MS[0];
          await sleep(Math.max(0, waitMs));
          continue;
        }
        if (res.status >= 500 && i < attempts - 1) {
          await sleep(BACKOFF_MS[i] || BACKOFF_MS[BACKOFF_MS.length - 1]);
          continue;
        }
        // 4xx or last attempt: surface truncated body for logs but don't try
        // to parse it.
        return { status: res.status, body: null, ok: false, headers };
      }
      // 2xx: full body, parse JSON, no truncation.
      try {
        const parsed = JSON.parse(body);
        return { status: res.status, body: parsed, ok: true, headers };
      } catch (e) {
        throw new Error(`fetchJson: non-JSON body from ${url}: ${e.message}`);
      }
    } catch (e) {
      lastErr = e;
      if (i < attempts - 1) {
        await sleep(BACKOFF_MS[i] || BACKOFF_MS[BACKOFF_MS.length - 1]);
        continue;
      }
      throw lastErr;
    }
  }
  throw lastErr || new Error("fetchJson: exhausted retries");
}

/**
 * fetchWithRetry that returns text. Convenience wrapper (body truncated).
 * @param {string} url
 * @param {RequestInit} [opts]
 * @param {object} [cfg]
 * @returns {Promise<HttpResponse>}
 */
export async function fetchText(url, opts = {}, cfg = {}) {
  return fetchWithRetry(url, opts, cfg);
}
