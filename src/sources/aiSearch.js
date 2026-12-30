import axios from 'axios';
import { withRetry } from '../util.js';

const API_URL = 'https://api.anthropic.com/v1/messages';
const KEYS = ['business_name_found', 'phone', 'website', 'address_found', 'source_urls', 'reasoning'];

/** Strict validation of the JSON the model must return. Returns { ok, value | error }. */
export function validateAiJson(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'not an object' };
  for (const k of KEYS) if (!(k in obj)) return { ok: false, error: `missing key ${k}` };
  const nullableString = (v) => v === null || typeof v === 'string';
  for (const k of ['business_name_found', 'phone', 'website', 'address_found', 'reasoning']) {
    if (!nullableString(obj[k])) return { ok: false, error: `${k} must be string or null` };
  }
  if (!Array.isArray(obj.source_urls) || !obj.source_urls.every((u) => typeof u === 'string' && /^https?:\/\//i.test(u))) return { ok: false, error: 'source_urls must be an array of http(s) URLs' };
  if (obj.website !== null && !/^https?:\/\//i.test(obj.website)) return { ok: false, error: 'website must be an http(s) URL or null' };
  if (obj.phone !== null && String(obj.phone).replace(/\D/g, '').length < 10) return { ok: false, error: 'phone has fewer than 10 digits' };
  const value = {
    business_name_found: obj.business_name_found?.trim() || null,
    phone: obj.phone?.trim() || null,
    website: obj.website?.trim() || null,
    address_found: obj.address_found?.trim() || null,
    source_urls: obj.source_urls,
    reasoning: obj.reasoning?.trim() || null
  };
  // A phone without any source URL cannot be trusted.
  if (value.phone && value.source_urls.length === 0) value.phone = null;
  return { ok: true, value };
}

/** Pulls the first top-level JSON object out of model text (handles ```json fences and chatter). */
export function extractJson(text) {
  const s = String(text ?? '');
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  const body = fence ? fence[1] : s;
  const start = body.indexOf('{');
  if (start < 0) return null;
  let depth = 0; let inStr = false; let esc = false;
  for (let i = start; i < body.length; i++) {
    const ch = body[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') { depth -= 1; if (depth === 0) { try { return JSON.parse(body.slice(start, i + 1)); } catch { return null; } } }
  }
  return null;
}

export function buildPrompt(profile) {
  const addr = profile.addresses[0];
  const lines = [
    `Business (newly registered New York LLC): ${profile.name}`,
    `County: ${profile.county || 'unknown'}`,
    addr ? `Owner/contact address on state filing: ${[addr.street, addr.street2, addr.city, addr.state, addr.zip].filter(Boolean).join(', ')}` : 'No reliable address on the state filing.',
    profile.owners.length ? `Possible owner name(s): ${profile.owners.join('; ')}` : 'Owner name unknown.'
  ];
  return `${lines.join('\n')}

Task: use web search to find this specific business's own public phone number and website.
Rules:
- Only use official / public sources (business website, Google Business info shown in search results, state or county records, professional boards).
- The phone and website must belong to THIS business (same name, or same owner AND same address). Never return a number belonging to a different business or person with a similar name.
- Do not return directory pages (Yelp, Facebook, YellowPages, Bizapedia, OpenCorporates, LinkedIn) as the website.
- Ignore registered-agent and virtual-office addresses.
- If you are not sure, use null. A missing value is much better than a wrong one.
Reply with ONLY one JSON object, no other text, exactly in this shape:
{"business_name_found": string|null, "phone": string|null, "website": string|null, "address_found": string|null, "source_urls": string[], "reasoning": string}`;
}

export function createAi({ apiKey, model, searchTool, cache, limiter, log, http = axios, stats = {}, retryBaseMs = 1000 }) {
  stats.ai = stats.ai || 0;
  return {
    name: 'AI web search',
    async lookup(profile) {
      const prompt = buildPrompt(profile);
      const key = `ai:${profile.id}:${profile.name}`;
      const parsed = await cache.wrap(key, async () => {
        const messages = [{ role: 'user', content: prompt }];
        let text = '';
        for (let turn = 0; turn < 4; turn++) {
          const data = await withRetry(async () => {
            await limiter.wait();
            stats.ai += 1;
            const r = await http.post(API_URL, {
              model, max_tokens: 1500,
              system: 'You are a careful business-data researcher. You never guess. You answer only with the requested JSON object.',
              tools: [{ type: searchTool, name: 'web_search', max_uses: 3, user_location: { type: 'approximate', country: 'US', region: 'New York' } }],
              messages
            }, { headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, timeout: 120000 });
            return r.data;
          }, { label: 'anthropic web_search', log, baseMs: retryBaseMs }).catch((e) => {
            const s = e?.response?.status;
            if (s === 401 || s === 403) { const f = new Error('Anthropic API key rejected. Check ANTHROPIC_API_KEY in .env'); f.fatal = true; throw f; }
            throw e;
          });
          text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
          if (data.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: data.content }); continue; }
          break;
        }
        return extractJson(text);
      });
      const v = validateAiJson(parsed);
      if (!v.ok) { log?.info(`AI JSON invalid for ${profile.id}: ${v.error}`); return []; }
      const r = v.value;
      if (!r.phone && !r.website) return [];
      return [{
        source: 'AI web search', name: r.business_name_found || '', address: r.address_found || '', phone: r.phone || '',
        website: r.website || '', websiteKnown: true, sourceUrl: r.source_urls[0] || '', aiReasoning: r.reasoning || ''
      }];
    }
  };
}
