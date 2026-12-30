import fs from 'node:fs';
import path from 'node:path';
import { RANK } from './matching.js';
import { NOT_FOUND } from './phone.js';

export const ENRICH_COLUMNS = ['niche', 'phone', 'phone_type', 'website', 'website_status', 'cms', 'confidence', 'source', 'source_url', 'matched_name', 'matched_address', 'checked_at', 'notes'];

export const POSTCARD_COLUMNS = ['dos_id', 'business_name', 'filing_date', 'county', 'niche', 'owner_name', 'mailing_name', 'mailing_address_1', 'mailing_address_2', 'mailing_city', 'mailing_state', 'mailing_zip', 'website', 'notes'];

export function csvEscape(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(columns, rows) {
  const lines = [columns.map(csvEscape).join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvEscape(r[c])).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

/** Adds duplicate-phone / duplicate-listing warnings across the batch. */
export function annotateDuplicates(items) {
  const byPhone = new Map();
  for (const it of items) {
    if (it.record.phone && it.record.phone !== NOT_FOUND) {
      const k = it.record.phone;
      byPhone.set(k, [...(byPhone.get(k) || []), it]);
    }
  }
  for (const [phone, list] of byPhone) {
    if (list.length > 1) {
      for (const it of list) it.record.notes = [it.record.notes, `phone ${phone} also matched ${list.length - 1} other LLC(s) in this run: shared line or chain, double check`].filter(Boolean).join('; ');
    }
  }
}

export function writeAll(outDir, headers, items, { minConfidence = 'MEDIUM' } = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  annotateDuplicates(items);
  const minRank = RANK[minConfidence] ?? RANK.MEDIUM;
  const full = items.map(({ raw, record }) => {
    const row = { ...raw };
    for (const c of ENRICH_COLUMNS) row[c] = record[c] ?? '';
    return row;
  });
  const columns = [...headers, ...ENRICH_COLUMNS];
  const counts = {};
  const write = (file, cols, rows) => { fs.writeFileSync(path.join(outDir, file), toCsv(cols, rows)); counts[file] = rows.length; };

  write('results.csv', columns, full);

  const hasPhone = (rec) => rec.phone && rec.phone !== NOT_FOUND && RANK[rec.confidence] >= minRank;
  write('hot-leads.csv', columns, full.filter((_, i) => hasPhone(items[i].record) && items[i].record.website === 'No website'));
  write('bad-website-leads.csv', columns, full.filter((_, i) => hasPhone(items[i].record) && items[i].record._badSite));

  const postcards = [];
  for (const { raw, record, canon } of items) {
    if (record.phone && record.phone !== NOT_FOUND && RANK[record.confidence] >= RANK.LOW) continue;
    const m = record._mail;
    if (!m) continue; // only registered-agent / virtual-office addresses: nothing safe to mail
    postcards.push({
      dos_id: canon.dos_id, business_name: canon.current_entity_name, filing_date: canon.initial_dos_filing_date, county: canon.county,
      niche: record.niche, owner_name: record._owner || '', mailing_name: record._owner || canon.current_entity_name,
      mailing_address_1: m.street, mailing_address_2: m.street2 || '', mailing_city: m.city, mailing_state: m.state, mailing_zip: m.zip,
      website: record.website, notes: record.notes
    });
  }
  write('no-phone-postcard.csv', POSTCARD_COLUMNS, postcards);
  return counts;
}
