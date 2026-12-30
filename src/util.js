import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(here, '..');

export function loadConfig(file) {
  const p = file ? path.resolve(file) : path.join(PROJECT_ROOT, 'config.json');
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Spaces out calls so one API never exceeds `perSecond` requests per second. */
export class RateLimiter {
  constructor(perSecond) {
    this.interval = perSecond > 0 ? 1000 / perSecond : 0;
    this.nextSlot = 0;
  }
  async wait() {
    if (!this.interval) return;
    const now = Date.now();
    const start = Math.max(now, this.nextSlot);
    this.nextSlot = start + this.interval;
    if (start > now) await sleep(start - now);
  }
}

export function isRetryable(err) {
  const status = err?.response?.status;
  if (status) return status === 408 || status === 425 || status === 429 || status >= 500;
  const code = err?.code;
  return ['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'ENOTFOUND', 'EAI_AGAIN', 'ERR_CANCELED', 'ECONNREFUSED', 'EPIPE'].includes(code) || err?.name === 'TimeoutError' || err?.name === 'AbortError';
}

/** Exponential backoff with jitter. Honors Retry-After. */
export async function withRetry(fn, { retries = 4, baseMs = 500, maxMs = 20000, label = 'call', log = null, shouldRetry = isRetryable } = {}) {
  let attempt = 0;
  for (;;) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt >= retries || !shouldRetry(err)) throw err;
      let delay = Math.min(maxMs, baseMs * 2 ** attempt) * (0.75 + Math.random() * 0.5);
      const ra = Number(err?.response?.headers?.['retry-after']);
      if (Number.isFinite(ra) && ra > 0) delay = Math.max(delay, Math.min(ra * 1000, maxMs));
      if (log) log.error(`${label} retry ${attempt + 1}/${retries}`, err);
      await sleep(delay);
      attempt += 1;
    }
  }
}

export function createLogger(file) {
  if (file) fs.mkdirSync(path.dirname(file), { recursive: true });
  const write = (line) => {
    if (!file) return;
    try { fs.appendFileSync(file, line + '\n'); } catch { /* ignore */ }
  };
  return {
    error(context, err) {
      const status = err?.response?.status ? ` [HTTP ${err.response.status}]` : '';
      const body = err?.response?.data ? ` body=${truncate(typeof err.response.data === 'string' ? err.response.data : JSON.stringify(err.response.data), 400)}` : '';
      write(`[${new Date().toISOString()}] ${context}: ${err?.message || err}${status}${body}`);
    },
    info(msg) { write(`[${new Date().toISOString()}] ${msg}`); }
  };
}

export function truncate(s, n) {
  s = String(s ?? '');
  return s.length > n ? s.slice(0, n) + '…' : s;
}

export function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

/** Cost estimate shown before a real run. Rows already in the cache cost nothing. */
export function estimateCost(config, rowsToPay, { ai = false, places = true } = {}) {
  const p = config.pricingUSD;
  const textSearches = places ? rowsToPay * p.placesTextSearchesPerRow : 0;
  const details = places ? rowsToPay * p.placesDetailsPerRow : 0;
  const placesCost = (textSearches * p.placesTextSearchPer1000 + details * p.placesDetailsPer1000) / 1000;
  const aiCost = ai ? rowsToPay * p.aiPerRow : 0;
  return { rows: rowsToPay, textSearches: Math.ceil(textSearches), details: Math.ceil(details), placesCost, aiCost, total: placesCost + aiCost };
}

export const money = (n) => `$${n.toFixed(2)}`;
