import axios from 'axios';
import { withRetry } from '../util.js';
import { normalizeName, personTokens, ownerMatch } from '../matching.js';

const NPI_URL = 'https://npiregistry.cms.hhs.gov/api/';

const title = (s) => String(s ?? '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

/** Converts an NPI API result into a candidate. */
export function npiToCandidate(r) {
  const basic = r.basic || {};
  if (basic.status && basic.status !== 'A') return null;
  const loc = (r.addresses || []).find((a) => a.address_purpose === 'LOCATION') || (r.addresses || [])[0];
  if (!loc) return null;
  const isOrg = r.enumeration_type === 'NPI-2';
  const name = isOrg ? basic.organization_name : [basic.first_name, basic.middle_name && basic.middle_name.length > 1 ? basic.middle_name : '', basic.last_name].filter(Boolean).join(' ');
  const zip = String(loc.postal_code || '').slice(0, 5);
  const address = [title(loc.address_1), title(loc.city), `${loc.state || ''} ${zip}`.trim()].filter(Boolean).join(', ');
  const tax = (r.taxonomies || []).find((t) => t.primary) || (r.taxonomies || [])[0];
  return {
    source: 'NPI Registry', name: isOrg ? title(name) : title(name), ownerText: isOrg ? (basic.authorized_official_first_name ? `${basic.authorized_official_first_name} ${basic.authorized_official_last_name}` : '') : name,
    address, phone: loc.telephone_number || '', website: '', websiteKnown: false,
    sourceUrl: `https://npiregistry.cms.hhs.gov/provider-view/${r.number}`, npi: r.number, isOrg, taxonomy: tax?.desc || ''
  };
}

export function createNpi({ cache, limiter, log, http = axios, retryBaseMs = 500 }) {
  async function query(params) {
    const qs = new URLSearchParams({ version: '2.1', limit: '25', ...params });
    const key = `npi:${qs.toString()}`;
    return cache.wrap(key, async () => {
      const data = await withRetry(async () => {
        await limiter.wait();
        const r = await http.get(`${NPI_URL}?${qs.toString()}`, { timeout: 15000 });
        return r.data;
      }, { label: `npi ${qs}`, log, baseMs: retryBaseMs });
      if (data?.Errors) return [];
      return data?.results || [];
    });
  }

  return {
    name: 'NPI Registry',
    query,
    async lookup(profile, judge) {
      const out = [];
      const seen = new Set();
      const add = (r, extra = {}) => {
        const c = npiToCandidate(r);
        if (c && !seen.has(c.npi)) { seen.add(c.npi); out.push({ ...c, ...extra }); }
      };
      const city = (profile.city || '').toUpperCase();
      const state = profile.state || 'NY';

      // a) by owner name (individual providers) and city/state
      for (const owner of profile.owners.slice(0, 2)) {
        const t = personTokens(owner);
        if (!t) continue;
        let results = city ? await query({ first_name: t.first, last_name: t.last, state, city }) : [];
        if (!results.length) results = await query({ first_name: t.first, last_name: t.last, state });
        const cands = results.map(npiToCandidate).filter(Boolean).filter((c) => ownerMatch(owner, c.name));
        const addrHits = cands.filter((c) => judge(c).addrMatch);
        const pool = addrHits.length ? addrHits : cands.filter((c) => city && c.address.toUpperCase().includes(city));
        // Same name + same city but no address agreement and several people => ambiguous.
        const ambiguous = !addrHits.length && pool.length > 1;
        for (const c of pool.slice(0, 5)) {
          const r = results.find((x) => String(x.number) === String(c.npi));
          if (r) add(r, { ambiguous });
        }
      }

      // b) by organization name
      const base = normalizeName(profile.name);
      if (base.length >= 3) {
        const first = base.split(' ').slice(0, 2).join(' ');
        const results = await query({ organization_name: `${first}*`, state, enumeration_type: 'NPI-2' });
        for (const r of results) add(r);
      }
      return out;
    }
  };
}
