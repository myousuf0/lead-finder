import axios from 'axios';
import { withRetry } from '../util.js';
import { RANK } from '../matching.js';

const SEARCH_URL = 'https://places.googleapis.com/v1/places:searchText';
const DETAILS_URL = 'https://places.googleapis.com/v1/places';

export class FatalApiError extends Error {
  constructor(msg) { super(msg); this.fatal = true; }
}

/**
 * Google Places API (New).
 *  1) Text Search with a cheap field mask (name + address only) to see whether a listing matches.
 *  2) Place Details (phone + website) only for listings that passed the match check, so we never pay for junk.
 */
export function createPlaces({ apiKey, cache, limiter, log, http = axios, stats = {}, retryBaseMs = 500 }) {
  stats.textSearch = stats.textSearch || 0;
  stats.details = stats.details || 0;

  const headers = (mask) => ({ 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': mask });

  const wrapErr = (e) => {
    const s = e?.response?.status;
    if (s === 400 && /API key not valid|API_KEY_INVALID/i.test(JSON.stringify(e.response.data || ''))) return new FatalApiError('Google Places API key is invalid. Check GOOGLE_PLACES_API_KEY in .env');
    if (s === 401 || s === 403) return new FatalApiError(`Google Places refused the request (HTTP ${s}). Check that "Places API (New)" is enabled, billing is on and the key is allowed to use it. ${e.response?.data?.error?.message || ''}`);
    return e;
  };

  async function textSearch(query) {
    const key = `places:ts:${query.toLowerCase()}`;
    return cache.wrap(key, async () => {
      const data = await withRetry(async () => {
        await limiter.wait();
        stats.textSearch += 1;
        const r = await http.post(SEARCH_URL, { textQuery: query, regionCode: 'US', maxResultCount: 5 }, {
          headers: headers('places.id,places.displayName,places.formattedAddress,places.businessStatus'), timeout: 15000
        });
        return r.data;
      }, { label: `places textSearch "${query}"`, log, baseMs: retryBaseMs }).catch((e) => { throw wrapErr(e); });
      return (data.places || []).map((p) => ({ id: p.id, name: p.displayName?.text || '', address: p.formattedAddress || '', status: p.businessStatus || '' }));
    });
  }

  async function details(id) {
    const key = `places:d:${id}`;
    return cache.wrap(key, async () => {
      const data = await withRetry(async () => {
        await limiter.wait();
        stats.details += 1;
        const r = await http.get(`${DETAILS_URL}/${encodeURIComponent(id)}`, {
          headers: headers('id,displayName,formattedAddress,nationalPhoneNumber,internationalPhoneNumber,websiteUri,businessStatus,googleMapsUri'), timeout: 15000
        });
        return r.data;
      }, { label: `places details ${id}`, log, baseMs: retryBaseMs }).catch((e) => { throw wrapErr(e); });
      return {
        id: data.id || id, name: data.displayName?.text || '', address: data.formattedAddress || '',
        phone: data.nationalPhoneNumber || data.internationalPhoneNumber || '', website: data.websiteUri || '',
        status: data.businessStatus || '', mapsUrl: data.googleMapsUri || ''
      };
    });
  }

  function queriesFor(profile) {
    const where = [profile.city, profile.state].filter(Boolean).join(' ') || `${profile.county || ''} County NY`.trim();
    const primary = `${profile.name} ${where}`.replace(/\s+/g, ' ').trim();
    const fallbacks = [];
    const addr = profile.addresses[0];
    for (const owner of profile.owners.slice(0, 2)) {
      fallbacks.push([owner, addr?.street, addr?.city, addr?.state].filter(Boolean).join(' ').replace(/\s+/g, ' '));
    }
    return { primary, fallbacks };
  }

  return {
    name: 'Google Places',
    stats,
    textSearch,
    details,
    async lookup(profile, judge) {
      const { primary, fallbacks } = queriesFor(profile);
      const found = new Map();
      const scan = async (q) => {
        const res = await textSearch(q);
        for (const r of res) {
          if (r.status === 'CLOSED_PERMANENTLY') continue;
          const j = judge({ name: r.name, address: r.address });
          if (j.confidence !== 'NONE' && !found.has(r.id)) found.set(r.id, { ...r, j, query: q });
        }
      };
      const best = () => [...found.values()].sort((a, b) => RANK[b.j.confidence] - RANK[a.j.confidence] || b.j.nameScore - a.j.nameScore);

      await scan(primary);
      if (!(best()[0] && best()[0].j.confidence === 'HIGH')) {
        for (const q of fallbacks) {
          await scan(q);
          if (best()[0] && best()[0].j.confidence === 'HIGH') break;
        }
      }
      const top = best();
      const toFetch = top.filter((c) => RANK[c.j.confidence] >= RANK.MEDIUM).slice(0, 2);
      if (!toFetch.length && top.length) toFetch.push(top[0]);
      const out = [];
      for (const c of toFetch) {
        const d = await details(c.id);
        if (d.status === 'CLOSED_PERMANENTLY') continue;
        out.push({
          source: 'Google Places', name: d.name || c.name, address: d.address || c.address, phone: d.phone, website: d.website,
          websiteKnown: true, sourceUrl: d.mapsUrl || `https://www.google.com/maps/place/?q=place_id:${c.id}`, placeId: c.id, via: c.query
        });
      }
      return out;
    }
  };
}
