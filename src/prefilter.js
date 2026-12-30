/** Free filters: date window, entity type, county, junk names, niche detection. */

export function parseDate(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s ?? '').trim());
  if (!m) return null;
  const d = new Date(Date.UTC(+m[3], +m[1] - 1, +m[2]));
  return Number.isNaN(d.getTime()) || d.getUTCMonth() !== +m[1] - 1 ? null : d;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Builds one whole-word, case-insensitive regex for a keyword list. */
export function keywordRegex(words) {
  if (!words || !words.length) return null;
  const parts = [...words].sort((a, b) => b.length - a.length).map((w) => escapeRe(w.trim()).replace(/\s+/g, '\\s+'));
  return new RegExp(`(?:^|[^A-Za-z0-9])(?:${parts.join('|')})(?=$|[^A-Za-z0-9])`, 'i');
}

export function detectNiche(name, config) {
  const text = String(name ?? '').replace(/[&/,.]/g, ' ');
  for (const niche of config.nichePriority) {
    const re = keywordRegex(config.niches[niche]);
    if (re && re.test(` ${text} `)) return niche;
  }
  return 'other';
}

export function isHealthcareNiche(niche, config) {
  return (config.healthcareNiches || []).includes(niche);
}

/** Returns a reason string if the name is junk, otherwise null. */
export function junkReason(name, niche, config) {
  const n = String(name ?? '').trim();
  const junkRe = keywordRegex(config.junkKeywords);
  if (junkRe && junkRe.test(` ${n} `)) return 'junk keyword (holding/property/investment...)';
  const stripped = n.replace(/\b(L\.?L\.?C\.?|INC\.?|CORP\.?)\s*$/i, '').trim();
  if (/^\d/.test(stripped) && niche === 'other') return 'numbered / address-style name';
  const suffixes = new Set((config.streetSuffixes || []).map((s) => s.toLowerCase()));
  const toks = stripped.toLowerCase().split(/\s+/);
  if (/\d/.test(stripped) && niche === 'other' && toks.some((t) => suffixes.has(t.replace(/\./g, '')))) return 'address-style name';
  if (/^\d/.test(stripped) && /^\d+[a-z]?\s+\w+/i.test(stripped) && toks.length <= 4 && niche === 'other') return 'numbered name';
  if (!/[a-z]/i.test(stripped)) return 'no letters in name';
  return null;
}

/**
 * Creates a row filter. `stats` counts why rows were dropped (shown in --dry-run).
 */
export function createPrefilter(opts, config) {
  const today = opts.today ? parseDate(isoToUs(opts.today)) : (() => { const t = new Date(); return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())); })();
  const days = Number.isFinite(opts.days) ? opts.days : config.defaults.days;
  const cutoff = new Date(today.getTime() - days * 86400000);
  const entityType = String(opts.entityType ?? config.defaults.entityType).trim().toUpperCase();
  const county = opts.county ? String(opts.county).trim().toUpperCase() : null;
  const niches = opts.niches && opts.niches.length ? new Set(opts.niches.map((x) => x.toLowerCase())) : null;
  const stats = { total: 0, passed: 0, date: 0, entityType: 0, county: 0, junk: 0, niche: 0, noName: 0 };

  function check(canon) {
    stats.total += 1;
    const d = parseDate(canon.initial_dos_filing_date);
    if (!d || d < cutoff || d > new Date(today.getTime() + 86400000)) { stats.date += 1; return { pass: false, reason: 'date' }; }
    if (entityType !== 'ALL' && canon.entity_type.trim().toUpperCase() !== entityType) { stats.entityType += 1; return { pass: false, reason: 'entityType' }; }
    if (county && canon.county.trim().toUpperCase() !== county) { stats.county += 1; return { pass: false, reason: 'county' }; }
    if (!canon.current_entity_name.trim()) { stats.noName += 1; return { pass: false, reason: 'noName' }; }
    const niche = detectNiche(canon.current_entity_name, config);
    const junk = junkReason(canon.current_entity_name, niche, config);
    if (junk) { stats.junk += 1; return { pass: false, reason: junk }; }
    if (niches && !niches.has(niche)) { stats.niche += 1; return { pass: false, reason: 'niche' }; }
    stats.passed += 1;
    return { pass: true, niche, date: d };
  }
  return { check, stats, cutoff, today, days };
}

function isoToUs(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : iso;
}
