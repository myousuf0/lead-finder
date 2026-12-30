import stringSimilarity from 'string-similarity';

export const RANK = { NONE: 0, LOW: 1, MEDIUM: 2, HIGH: 3 };

const SUFFIXES = new Set(['LLC', 'LLP', 'INC', 'INCORPORATED', 'CORP', 'CORPORATION', 'CO', 'COMPANY', 'LTD', 'PLLC', 'PC', 'LP']);

/** Upper-case, strip punctuation and legal suffixes: "Joe's Pizza, L.L.C." -> "JOES PIZZA". */
export function normalizeName(name) {
  let s = String(name ?? '').toUpperCase();
  s = s.replace(/&/g, ' AND ').replace(/\bL\.?\s?L\.?\s?C\.?(?=\W|$)/g, ' LLC ').replace(/['’`]/g, '');
  s = s.replace(/[^A-Z0-9]+/g, ' ').trim();
  let toks = s.split(' ').filter(Boolean);
  while (toks.length > 1 && SUFFIXES.has(toks[toks.length - 1])) toks.pop();
  if (toks.length > 1 && toks[0] === 'THE') toks.shift();
  return toks.join(' ');
}

export function nameSimilarity(a, b) {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const dice = stringSimilarity.compareTwoStrings(na, nb);
  const squashed = stringSimilarity.compareTwoStrings(na.replace(/ /g, ''), nb.replace(/ /g, ''));
  const ta = na.split(' ');
  const tb = nb.split(' ');
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  let tokenScore = 0;
  if (short.length >= 2) {
    const set = new Set(long);
    const hit = short.filter((t) => set.has(t)).length;
    const frac = hit / short.length;
    tokenScore = long.length - short.length <= 2 ? 0.92 * frac : 0.7 * frac;
    if (frac < 1) tokenScore *= 0.8;
  }
  return Math.max(dice, squashed, tokenScore);
}

/* ---------------- addresses ---------------- */

const ADDR_WORDS = [
  [/\bNORTH\b/g, 'N'], [/\bSOUTH\b/g, 'S'], [/\bEAST\b/g, 'E'], [/\bWEST\b/g, 'W'],
  [/\bAVENUE\b/g, 'AVE'], [/\bSTREET\b/g, 'ST'], [/\bROAD\b/g, 'RD'], [/\bBOULEVARD\b/g, 'BLVD'],
  [/\bDRIVE\b/g, 'DR'], [/\bLANE\b/g, 'LN'], [/\bCOURT\b/g, 'CT'], [/\bPLACE\b/g, 'PL'],
  [/\bHIGHWAY\b/g, 'HWY'], [/\bPARKWAY\b/g, 'PKWY'], [/\bTURNPIKE\b/g, 'TPKE'], [/\bTERRACE\b/g, 'TER'],
  [/\bCIRCLE\b/g, 'CIR'], [/\bSQUARE\b/g, 'SQ'], [/\bSAINT\b/g, 'ST'], [/\bAVE?\b\.?/g, 'AVE']
];

export function normalizeStreet(street) {
  let s = String(street ?? '').toUpperCase().replace(/[.,]/g, ' ');
  s = s.replace(/\b(APT|APARTMENT|UNIT|STE|SUITE|FL|FLOOR|RM|ROOM|BLDG|BUILDING)\.?\s*#?\s*[A-Z0-9-]+\b/g, ' ').replace(/#\s*[A-Z0-9-]+/g, ' ');
  s = s.replace(/(\d+)(ST|ND|RD|TH)\b/g, '$1');
  for (const [re, rep] of ADDR_WORDS) s = s.replace(re, rep);
  return s.replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function streetNumber(street) {
  const m = /^\s*(\d+[A-Z]?(?:-\d+)?)\b/.exec(normalizeStreet(street));
  return m ? m[1] : null;
}

/** Splits "114 N Bayview Ave, Freeport, NY 11520, USA" into parts. */
export function parseAddressString(str) {
  const parts = String(str ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  const out = { street: parts[0] || '', city: '', state: '', zip: '' };
  const zip = /\b(\d{5})(?:-\d{4})?\b/.exec(String(str));
  if (zip) out.zip = zip[1];
  const st = /\b([A-Z]{2})\s+\d{5}\b/.exec(String(str)) || /,\s*([A-Z]{2})\s*(?:,|$)/.exec(String(str));
  if (st) out.state = st[1];
  if (parts.length >= 3) out.city = parts[1];
  return out;
}

/** Same building? Needs equal street number AND similar street name AND (zip or city agreement when known). */
export function addressMatch(a, b, threshold = 0.85) {
  const pa = typeof a === 'string' ? parseAddressString(a) : a;
  const pb = typeof b === 'string' ? parseAddressString(b) : b;
  const na = streetNumber(pa.street);
  const nb = streetNumber(pb.street);
  if (!na || !nb || na !== nb) return false;
  const sa = normalizeStreet(pa.street);
  const sb = normalizeStreet(pb.street);
  if (stringSimilarity.compareTwoStrings(sa, sb) < threshold && !(sa.startsWith(sb) || sb.startsWith(sa))) return false;
  const za = String(pa.zip || '').slice(0, 5);
  const zb = String(pb.zip || '').slice(0, 5);
  if (za && zb) return za === zb;
  const ca = String(pa.city || '').toUpperCase().trim();
  const cb = String(pb.city || '').toUpperCase().trim();
  if (ca && cb) return ca === cb || stringSimilarity.compareTwoStrings(ca, cb) > 0.8;
  return true;
}

/* ---------------- registered agents / virtual offices ---------------- */

export function makeAgentDetector(config) {
  const names = config.registeredAgents.names.map((n) => n.toUpperCase());
  const patterns = config.registeredAgents.addressPatterns.map((p) => new RegExp(p, 'i'));
  return {
    isAgentName(name) {
      const n = String(name ?? '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ');
      return names.find((a) => n.includes(a.replace(/[^A-Z0-9 ]+/g, ' '))) || null;
    },
    /** parts: { street, street2, city } or a string */
    isAgentAddress(addr) {
      const parts = typeof addr === 'string' ? { street: addr } : addr;
      const lines = [parts.street, parts.street2, `${parts.street || ''} ${parts.street2 || ''}`]
        .map((x) => String(x ?? '').toUpperCase().replace(/\s+/g, ' ').trim()).filter(Boolean);
      for (const line of lines) for (const re of patterns) if (re.test(line)) return `matches "${re.source.replace(/\\b/g, '')}"`;
      return null;
    }
  };
}

/* ---------------- owners ---------------- */

const COMPANY_WORDS = /\b(LLC|INC|CORP|CORPORATION|CO|COMPANY|SERVICES|SERVICE|GROUP|ENTERPRISES|LTD|TRUST|AGENT|AGENTS|REGISTERED|BUSINESS|FILINGS|SOLUTIONS|HOLDINGS|ASSOCIATES|PARTNERS|LLP|PLLC|THE|OF|AND|CENTER|BANK|FUND|STATE|NEW YORK)\b/i;

export function looksLikePerson(name) {
  const s = String(name ?? '').trim();
  if (!s || /\d/.test(s) || COMPANY_WORDS.test(s)) return false;
  const toks = s.replace(/,/g, ' ').split(/\s+/).filter(Boolean);
  return toks.length >= 2 && toks.length <= 4 && toks.every((t) => /^[A-Za-z.'’-]+$/.test(t));
}

const PERSON_SUFFIX = new Set(['JR', 'SR', 'II', 'III', 'IV', 'MD', 'DDS', 'DMD', 'DO', 'PHD', 'ESQ']);

export function personTokens(name) {
  let s = String(name ?? '').toUpperCase();
  if (s.includes(',')) { const [last, rest] = s.split(','); s = `${rest || ''} ${last}`; }
  const toks = s.replace(/[^A-Z\s'-]/g, ' ').replace(/['’]/g, '').split(/\s+/).filter((t) => t && !PERSON_SUFFIX.has(t));
  const real = toks.filter((t) => t.length > 1);
  if (real.length < 2) return null;
  return { first: real[0], last: real[real.length - 1] };
}

/** True if both first and last name of the owner appear in `text`. */
export function ownerMatch(ownerName, text) {
  const t = personTokens(ownerName);
  if (!t) return false;
  const words = new Set(String(text ?? '').toUpperCase().replace(/['’]/g, '').replace(/[^A-Z\s-]/g, ' ').split(/\s+/).filter(Boolean));
  return words.has(t.first) && words.has(t.last);
}

/* ---------------- profile of an LLC row ---------------- */

/** Collects the usable addresses/owners of an LLC and flags registered-agent / virtual-office ones. */
export function buildProfile(canon, config) {
  const det = makeAgentDetector(config);
  const warnings = [];
  const addresses = [];
  const flagged = [];
  const owners = [];

  const groups = [
    ['process', canon.dos_process_name, canon.dos_process_address_1, canon.dos_process_address_2, canon.dos_process_city, canon.dos_process_state, canon.dos_process_zip],
    ['ceo', canon.chairman_name, canon.chairman_address_1, canon.chairman_address_2, canon.chairman_city, canon.chairman_state, canon.chairman_zip],
    ['location', canon.location_name, canon.location_address_1, canon.location_address_2, canon.location_city, canon.location_state, canon.location_zip]
  ];
  for (const [label, name, a1, a2, city, state, zip] of groups) {
    const agentName = det.isAgentName(name);
    if (a1) {
      const addr = { label, street: a1, street2: a2, city, state: (state || '').toUpperCase(), zip: String(zip || '').slice(0, 5) };
      const reason = det.isAgentAddress({ street: a1, street2: a2 }) || (agentName ? `name is a registered agent (${agentName})` : null);
      if (reason) { flagged.push({ ...addr, reason }); warnings.push(`${label} address looks like registered agent / virtual office (${reason}): not used for matching`); }
      else addresses.push(addr);
    }
    if (name && !agentName && looksLikePerson(name) && !owners.includes(name)) {
      const norm = normalizeName(name);
      if (norm !== normalizeName(canon.current_entity_name)) owners.push(name);
    }
  }
  if (canon.registered_agent_name || canon.registered_agent_address_1) {
    warnings.push('registered agent fields present: ignored for matching');
  }
  const first = addresses[0];
  return {
    id: canon.dos_id,
    name: canon.current_entity_name,
    county: canon.county,
    owners,
    addresses,
    flaggedAddresses: flagged,
    warnings,
    city: first?.city || '',
    state: first?.state || 'NY',
    states: [...new Set(['NY', ...addresses.map((a) => a.state).filter((s) => /^[A-Z]{2}$/.test(s))])],
    agentDetector: det
  };
}

/* ---------------- scoring ---------------- */

/**
 * candidate: { name, address (string), ownerText? }
 * Returns { confidence, nameScore, addrMatch, ownerMatch, notes[] }
 */
export function scoreCandidate(profile, cand, config) {
  const th = config.thresholds;
  const notes = [];
  const nameScore = nameSimilarity(profile.name, cand.name);
  const candAddr = typeof cand.address === 'string' ? parseAddressString(cand.address) : (cand.address || { street: '' });

  let addrOk = false;
  if (cand.address) {
    const agentAddr = profile.agentDetector.isAgentAddress(candAddr);
    if (agentAddr) notes.push('listing address looks like registered agent / virtual office: ignored');
    else addrOk = profile.addresses.some((a) => addressMatch(a, candAddr, th.addressStreetSimilarity));
  }

  const ownerText = `${cand.name || ''} ${cand.ownerText || ''}`;
  const ownerOk = profile.owners.some((o) => ownerMatch(o, ownerText));

  const candState = candAddr.state;
  const stateOk = !candState || profile.states.includes(candState);
  if (!stateOk) notes.push(`listing is in ${candState}, LLC is in ${profile.states.join('/')}`);

  const nameStrong = nameScore >= th.nameStrong;
  const nameWeak = nameScore >= th.nameWeak;
  let confidence = 'NONE';
  if (stateOk) {
    if (nameStrong && (addrOk || ownerOk)) confidence = 'HIGH';
    else if (addrOk || ownerOk) confidence = 'MEDIUM';
    else if (nameWeak) confidence = 'LOW';
  }
  if (confidence === 'MEDIUM') notes.push(`${addrOk && ownerOk ? 'address + owner' : addrOk ? 'address-only' : 'owner-only'} match: confirm identity when calling`);
  if (confidence === 'LOW') notes.push('weak name-only match: verify before calling');
  if (cand.ambiguous && RANK[confidence] > RANK.LOW) { confidence = 'LOW'; notes.push('ambiguous: several people with this name'); }
  return { confidence, nameScore: Math.round(nameScore * 100) / 100, addrMatch: addrOk, ownerMatch: ownerOk, notes };
}
