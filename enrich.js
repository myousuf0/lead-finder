#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import axios from 'axios';
import dotenv from 'dotenv';
import pLimit from 'p-limit';

import { openCsv } from './src/csv.js';
import { createPrefilter, isHealthcareNiche } from './src/prefilter.js';
import { buildProfile, scoreCandidate, RANK } from './src/matching.js';
import { normalizePhone, NOT_FOUND } from './src/phone.js';
import { createPlaces } from './src/sources/places.js';
import { createNpi } from './src/sources/npi.js';
import { createAi } from './src/sources/aiSearch.js';
import { checkWebsite, isBadSite, isDirectoryUrl, NO_WEBSITE } from './src/websiteCheck.js';
import { Cache } from './src/cache.js';
import { writeAll } from './src/export.js';
import { PROJECT_ROOT, loadConfig, createLogger, RateLimiter, estimateCost, money, todayIso } from './src/util.js';

const REMINDER = `
Reminder before you contact anyone:
 - Check every number against the National Do Not Call Registry (donotcall.gov). B2B live calls are generally allowed, but keep your own do-not-call list.
 - TCPA: no auto-dialers, pre-recorded calls or text messages without prior written consent. Mobile numbers need extra care.
 - Cold email must follow CAN-SPAM: honest subject, your real address, and a working opt-out.
 - MEDIUM / LOW rows: confirm you reached the right business before pitching.
 (This is general information, not legal advice.)
`;

/* ------------------------------------------------------------------ */
/* Per-row pipeline (exported so tests can inject fake sources)        */
/* ------------------------------------------------------------------ */

function pickMailingAddress(profile) {
  const a = profile.addresses[0];
  return a ? { street: a.street, street2: a.street2 || '', city: a.city, state: a.state, zip: a.zip } : null;
}

const better = (x, y) => !y || RANK[x.j.confidence] > RANK[y.j.confidence] || (RANK[x.j.confidence] === RANK[y.j.confidence] && x.j.nameScore > y.j.nameScore);

/**
 * Looks up one LLC. ctx = { config, cache, sources: [{ name, applies(profile,niche), lookup(profile, judge) }],
 *   checkSite(url) , opts: { ai, refresh }, now() }
 */
export async function processRow(row, niche, ctx) {
  const { config, cache, sources, opts = {} } = ctx;
  const canon = row.canon;
  const key = `result:${canon.dos_id}:${opts.ai ? 'ai' : 'noai'}`;
  if (!opts.refresh && cache.has(key)) return { record: cache.get(key), cached: true };

  const profile = buildProfile(canon, config);
  const judge = (cand) => scoreCandidate(profile, cand, config);
  const entries = [];
  const sourceErrors = [];
  let best = null;

  for (const src of sources) {
    if (src.applies && !src.applies(profile, niche)) continue;
    if (best && best.j.confidence === 'HIGH' && best.phone.valid) break; // stop once HIGH is reached
    let cands = [];
    try {
      cands = await src.lookup(profile, judge);
    } catch (err) {
      if (err.fatal) throw err;
      ctx.log?.error(`${src.name} lookup failed for ${canon.dos_id} ${canon.current_entity_name}`, err);
      sourceErrors.push(`${src.name} error`);
      continue;
    }
    for (const cand of cands) {
      const j = judge(cand);
      const phone = normalizePhone(cand.phone);
      const entry = { cand, j, phone };
      entries.push(entry);
      if (j.confidence === 'NONE') continue;
      // Prefer entries that actually carry a usable phone.
      const rank = (e) => (e.phone.valid ? 10 : 0) + RANK[e.j.confidence];
      if (!best || rank(entry) > rank(best) || (rank(entry) === rank(best) && better(entry, best))) best = entry;
    }
  }

  const base = {
    niche, phone: NOT_FOUND, phone_type: '', website: NO_WEBSITE, website_status: 'No website found', cms: '', confidence: 'NONE',
    source: '', source_url: '', matched_name: '', matched_address: '', checked_at: ctx.now ? ctx.now() : new Date().toISOString(), notes: '',
    _badSite: false, _mail: pickMailingAddress(profile), _owner: profile.owners[0] || ''
  };
  const notes = [...profile.warnings, ...sourceErrors];
  const rec = { ...base };

  if (best && best.j.confidence !== 'NONE') {
    const { cand, j, phone } = best;
    rec.source = cand.source;
    rec.source_url = cand.sourceUrl || '';
    rec.matched_name = cand.name || '';
    rec.matched_address = cand.address || '';
    notes.push(...j.notes);
    if (cand.aiReasoning) notes.push(`AI: ${cand.aiReasoning}`);
    if (cand.taxonomy) notes.push(`NPI: ${cand.taxonomy}`);

    if (phone.valid) {
      rec.phone = phone.formatted;
      rec.phone_type = phone.type;
      rec.confidence = j.confidence;
      if (['mobile', 'landline_or_mobile'].includes(phone.type)) notes.push('may be a mobile number: TCPA, no auto-dial or text without consent');
    } else {
      rec.confidence = 'NONE';
      notes.push(cand.phone ? `matched listing has an invalid phone (${cand.phone})` : 'matched listing has no phone');
    }

    // Website
    if (cand.website && RANK[j.confidence] >= RANK.MEDIUM) {
      const chk = await ctx.checkSite(cand.website);
      if (chk.status === 'ok' || chk.status === 'blocked' || chk.status === 'unreachable') {
        rec.website = chk.url || cand.website;
        rec.website_status = chk.label;
        rec.cms = chk.cms || '';
        rec._badSite = isBadSite(chk) || chk.status === 'unreachable';
        if (chk.status === 'unreachable') notes.push('website did not load: counts as a bad-website lead');
      } else {
        rec.website_status = chk.label;
        notes.push(`rejected website ${cand.website}`);
      }
    } else if (cand.websiteKnown === false) {
      rec.website_status = 'No website found (source has no website data)';
      notes.push(`${cand.source} has no website field: website not verified`);
    } else if (cand.website) {
      rec.website_status = 'Website ignored (low-confidence match)';
      notes.push(`ignored website ${cand.website}`);
    }
  } else {
    // nothing matched: keep any rejected-looking candidate info out of the output (never guess)
    if (entries.length) notes.push(`${entries.length} listing(s) found but none matched this LLC`);
  }

  if (rec.phone === NOT_FOUND && rec.confidence === 'NONE' && !rec.source) rec.notes = '';
  rec.notes = [...new Set(notes)].join('; ');
  if (!sourceErrors.length) cache.set(key, rec); // do not cache rows where a source failed: they are retried on resume
  return { record: rec, cached: false };
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

function parseCli(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      days: { type: 'string' }, limit: { type: 'string' }, county: { type: 'string' }, niches: { type: 'string' },
      'entity-type': { type: 'string' }, input: { type: 'string' }, output: { type: 'string' }, config: { type: 'string' },
      concurrency: { type: 'string' }, 'min-confidence': { type: 'string' }, today: { type: 'string' },
      ai: { type: 'boolean', default: false }, 'dry-run': { type: 'boolean', default: false }, yes: { type: 'boolean', short: 'y', default: false },
      refresh: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false }
    }
  });
  return values;
}

const HELP = `LeadFinder: enrich new NY LLCs with phone + website

Usage: npm start -- [options]
  --days N              only LLCs filed in the last N days (default 60)
  --limit N             process at most N LLCs (newest first) to control cost
  --county NAME         only this county (e.g. Nassau)
  --niches a,b,c        only these niches (dental, roofing, plumbing, salon, barber, restaurant, cafe, cleaning,
                        construction, trucking, law, consulting, medical, therapy, auto, fitness, other)
  --entity-type TEXT    default "DOMESTIC LIMITED LIABILITY COMPANY" (use ALL for no filter)
  --ai                  also use Claude web search as a last resort (needs ANTHROPIC_API_KEY, costs extra)
  --dry-run             free filters only: show row count and estimated cost
  --yes, -y             skip the confirmation prompt
  --min-confidence X    lowest confidence allowed in hot-leads / bad-website lists (HIGH|MEDIUM|LOW, default MEDIUM)
  --concurrency N       parallel lookups (default 5)
  --refresh             ignore cached row results (API lookups stay cached)
  --input FILE / --output DIR / --config FILE / --today YYYY-MM-DD
`;

function ask(q) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((res) => rl.question(q, (a) => { rl.close(); res(a); }));
}

function findInput(dir) {
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => /\.csv$/i.test(f));
  const pref = files.find((f) => /^Active_Corporations/i.test(f));
  return pref ? path.join(dir, pref) : files[0] ? path.join(dir, files[0]) : null;
}

export async function main(argv = process.argv.slice(2)) {
  dotenv.config({ path: path.join(PROJECT_ROOT, '.env'), quiet: true });
  const cli = parseCli(argv);
  if (cli.help) { console.log(HELP); return 0; }
  const config = loadConfig(cli.config);

  const num = (v, name) => { if (v === undefined) return undefined; const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new Error(`--${name} must be a positive number`); return n; };
  const opts = {
    days: num(cli.days, 'days') ?? config.defaults.days,
    limit: num(cli.limit, 'limit'),
    county: cli.county,
    niches: cli.niches ? cli.niches.split(',').map((s) => s.trim()).filter(Boolean) : null,
    entityType: cli['entity-type'] ?? config.defaults.entityType,
    ai: cli.ai, refresh: cli.refresh, today: cli.today,
    concurrency: num(cli.concurrency, 'concurrency') ?? config.defaults.concurrency,
    minConfidence: (cli['min-confidence'] || config.defaults.minConfidenceForLeads).toUpperCase()
  };
  if (!(opts.minConfidence in RANK) || opts.minConfidence === 'NONE') throw new Error('--min-confidence must be HIGH, MEDIUM or LOW');

  const inputDir = path.join(PROJECT_ROOT, 'input');
  const inputFile = cli.input ? path.resolve(cli.input) : findInput(inputDir);
  if (!inputFile || !fs.existsSync(inputFile)) {
    console.error(`No input CSV found. Put the NY "Active Corporations" CSV in ${inputDir}`);
    return 1;
  }
  const outDir = cli.output ? path.resolve(cli.output) : path.join(PROJECT_ROOT, 'output');
  fs.mkdirSync(outDir, { recursive: true });

  /* ---- stage 1: free pre-filter (streaming) ---- */
  console.log(`Reading ${path.basename(inputFile)} ...`);
  const csv = await openCsv(inputFile);
  console.log(csv.hasHeader ? 'Header row detected.' : 'No header row: using the NY 30-column order.');
  const pre = createPrefilter(opts, config);
  const selected = [];
  for await (const row of csv.rows) {
    const r = pre.check(row.canon);
    if (r.pass) selected.push({ ...row, niche: r.niche, date: r.date });
  }
  selected.sort((a, b) => b.date - a.date || String(b.canon.dos_id).localeCompare(String(a.canon.dos_id)));
  const total = opts.limit !== undefined ? selected.slice(0, opts.limit) : selected;

  const s = pre.stats;
  const nicheCounts = {};
  for (const r of total) nicheCounts[r.niche] = (nicheCounts[r.niche] || 0) + 1;
  console.log(`\nRows read: ${s.total}`);
  console.log(`  dropped: date window ${s.date}, entity type ${s.entityType}, county ${s.county}, junk names ${s.junk}, niche ${s.niche}`);
  console.log(`  passed free filters: ${s.passed}${opts.limit !== undefined ? ` (limited to ${total.length})` : ''}`);
  console.log(`  window: ${opts.days} days (since ${pre.cutoff.toISOString().slice(0, 10)})`);
  console.log(`  niches: ${Object.entries(nicheCounts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`);

  /* ---- cost estimate ---- */
  const cache = new Cache(path.join(outDir, 'cache.json')).load();
  const aiSuffix = opts.ai ? 'ai' : 'noai';
  const uncached = opts.refresh ? total.length : total.filter((r) => !cache.has(`result:${r.canon.dos_id}:${aiSuffix}`)).length;
  const placesKey = process.env.GOOGLE_PLACES_API_KEY;
  const est = estimateCost(config, uncached, { ai: opts.ai, places: !!placesKey || cli['dry-run'] });
  console.log(`\nWould process: ${total.length} rows (${total.length - uncached} already cached, ${uncached} need API calls)`);
  console.log(`Estimated cost: ~${money(est.total)} (Places ≈ ${money(est.placesCost)} for ~${est.textSearches} text searches + ~${est.details} detail calls${opts.ai ? `; AI ≈ ${money(est.aiCost)}` : ''}). NPI Registry is free. Prices are approximate.`);

  if (cli['dry-run']) { console.log('\nDry run only: no API calls made, nothing written.'); return 0; }
  if (!total.length) { console.log('\nNothing to process. Try a larger --days value.'); return 0; }

  if (!placesKey) console.warn('\nWARNING: GOOGLE_PLACES_API_KEY is not set in .env: only the free NPI Registry will be used (healthcare names).');
  if (opts.ai && !process.env.ANTHROPIC_API_KEY) { console.error('\n--ai needs ANTHROPIC_API_KEY in .env'); return 1; }
  if (!placesKey && !opts.ai && !total.some((r) => isHealthcareNiche(r.niche, config))) { console.error('\nNo API key available for these rows. Create .env from .env.example first.'); return 1; }

  if (!cli.yes) {
    if (!process.stdin.isTTY) { console.error('\nNot an interactive terminal: re-run with --yes to confirm.'); return 1; }
    const a = (await ask('\nContinue? (y/N) ')).trim().toLowerCase();
    if (a !== 'y' && a !== 'yes') { console.log('Cancelled. Nothing was charged.'); return 0; }
  }

  /* ---- stage 2: enrichment ---- */
  const log = createLogger(path.join(outDir, 'errors.log'));
  const stats = {};
  const rl = config.rateLimits;
  const sources = [];
  sources.push({ ...createNpi({ cache, limiter: new RateLimiter(rl.npiPerSecond), log }), applies: (p, niche) => isHealthcareNiche(niche, config) || /\b(clinic|medical|dental|therapy)\b/i.test(p.name) });
  if (placesKey) sources.push(createPlaces({ apiKey: placesKey, cache, limiter: new RateLimiter(rl.placesPerSecond), log, stats }));
  if (opts.ai) {
    sources.push(createAi({
      apiKey: process.env.ANTHROPIC_API_KEY, model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
      searchTool: process.env.ANTHROPIC_WEB_SEARCH_TOOL || 'web_search_20250305', cache, limiter: new RateLimiter(rl.anthropicPerSecond), log, stats
    }));
  }
  const checkSite = (url) => cache.wrap(`site:${url}`, () => checkWebsite(url, { config, http: axios }));
  const ctx = { config, cache, sources, checkSite, opts, log };

  const items = new Array(total.length);
  let done = 0; let hits = 0; let aborted = null;
  const isTTY = process.stdout.isTTY;
  const progress = () => {
    const line = `Processed ${done}/${total.length} | phones found: ${hits}`;
    if (isTTY) process.stdout.write(`\r${line}   `);
    else if (done % 10 === 0 || done === total.length) console.log(line);
  };
  const finish = () => {
    cache.flush();
    const done_ = items.map((it, i) => (it ? { raw: total[i].raw, canon: total[i].canon, record: it } : null)).filter(Boolean);
    return writeAll(outDir, csv.headers, done_, { minConfidence: opts.minConfidence });
  };
  let interrupted = false;
  process.on('SIGINT', () => {
    if (interrupted) process.exit(130);
    interrupted = true;
    console.log('\nInterrupted: saving progress (run again to resume from the cache) ...');
    aborted = aborted || 'interrupted';
  });

  const limit = pLimit(Math.max(1, Math.floor(opts.concurrency)));
  await Promise.all(total.map((row, i) => limit(async () => {
    if (aborted) return;
    try {
      const { record } = await processRow(row, row.niche, ctx);
      items[i] = record;
      if (record.phone !== NOT_FOUND) hits += 1;
    } catch (err) {
      log.error(`row ${row.canon.dos_id} ${row.canon.current_entity_name}`, err);
      if (err.fatal) { aborted = err.message; return; }
      items[i] = { niche: row.niche, phone: NOT_FOUND, phone_type: '', website: NO_WEBSITE, website_status: 'Not checked (error)', cms: '', confidence: 'NONE', source: '', source_url: '', matched_name: '', matched_address: '', checked_at: new Date().toISOString(), notes: `error: ${err.message} (see errors.log)`, _mail: pickMailingAddress(buildProfile(row.canon, config)), _owner: '' };
    }
    done += 1;
    progress();
    if (done % 25 === 0) cache.flush();
  })));
  if (isTTY) process.stdout.write('\n');

  const counts = finish();
  const conf = { HIGH: 0, MEDIUM: 0, LOW: 0, NONE: 0 };
  for (const it of items) if (it) conf[it.confidence] += 1;
  console.log(`\n${aborted ? `STOPPED EARLY: ${aborted}\n` : ''}Done. ${done} rows processed, phones found: ${hits}  (HIGH ${conf.HIGH}, MEDIUM ${conf.MEDIUM}, LOW ${conf.LOW}, not found ${conf.NONE})`);
  const usage = [];
  if (stats.textSearch !== undefined) usage.push(`${stats.textSearch} Places text searches, ${stats.details} detail calls`);
  if (stats.ai) usage.push(`${stats.ai} AI calls`);
  if (usage.length) console.log(`API calls made this run (cache misses only): ${usage.join(', ')}`);
  console.log(`\nFiles written to ${outDir}:`);
  for (const [f, n] of Object.entries(counts)) console.log(`  ${f.padEnd(24)} ${n} rows`);
  console.log(`  cache.json               ${cache.size()} cached lookups`);
  if (fs.existsSync(path.join(outDir, 'errors.log'))) console.log('  errors.log               (some calls failed, see file)');
  console.log(REMINDER);
  return aborted && aborted !== 'interrupted' ? 2 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((code) => process.exit(code)).catch((err) => { console.error(`\nError: ${err.message}`); process.exit(1); });
}
