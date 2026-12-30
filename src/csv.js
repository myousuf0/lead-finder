import fs from 'node:fs';
import { parse } from 'csv-parse';

/** NY "Active Corporations" column order (the first 18 are fixed by the spec, the rest follow the real export). */
export const NY_COLUMNS = [
  'dos_id', 'current_entity_name', 'initial_dos_filing_date', 'county', 'jurisdiction', 'entity_type',
  'dos_process_name', 'dos_process_address_1', 'dos_process_address_2', 'dos_process_city', 'dos_process_state', 'dos_process_zip',
  'chairman_name', 'chairman_address_1', 'chairman_address_2', 'chairman_city', 'chairman_state', 'chairman_zip',
  'registered_agent_name', 'registered_agent_address_1', 'registered_agent_address_2', 'registered_agent_city', 'registered_agent_state', 'registered_agent_zip',
  'location_name', 'location_address_1', 'location_address_2', 'location_city', 'location_state', 'location_zip'
];

const ALIASES = {
  ceo_name: 'chairman_name', ceo_address_1: 'chairman_address_1', ceo_address_2: 'chairman_address_2',
  ceo_city: 'chairman_city', ceo_state: 'chairman_state', ceo_zip: 'chairman_zip',
  entity_name: 'current_entity_name', filing_date: 'initial_dos_filing_date', dos_id_number: 'dos_id'
};
const KNOWN = new Set([...NY_COLUMNS, ...Object.keys(ALIASES)]);
const DATE_RE = /^\d{1,2}\/\d{1,2}\/\d{4}$/;

export const headerKey = (h) => String(h ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/** True when the first row looks like column titles rather than data. */
export function looksLikeHeader(cells) {
  const keys = cells.map(headerKey);
  const hits = keys.filter((k) => KNOWN.has(k)).length;
  if (hits >= 3) return true;
  const isDataRow = /^\d+$/.test(String(cells[0] ?? '').trim()) && DATE_RE.test(String(cells[2] ?? '').trim());
  if (isDataRow) return false;
  return hits >= 1 && !/^\d+$/.test(String(cells[0] ?? '').trim());
}

function canonicalize(headerKeys, values) {
  const c = {};
  headerKeys.forEach((k, i) => {
    const key = ALIASES[k] || k;
    if (NY_COLUMNS.includes(key) && c[key] === undefined) c[key] = (values[i] ?? '').trim();
  });
  for (const col of NY_COLUMNS) if (c[col] === undefined) c[col] = '';
  return c;
}

/**
 * Opens a CSV (path or Readable) as a stream. Resolves once the first row is read so
 * header information is available. `rows` is an async generator yielding
 * { raw, canon, line } without ever holding the whole file in memory.
 */
export async function openCsv(source) {
  const input = typeof source === 'string' ? fs.createReadStream(source) : source;
  const parser = input.pipe(parse({ bom: true, relax_column_count: true, relax_quotes: true, skip_empty_lines: true }));
  parser.on('error', () => {});
  const it = parser[Symbol.asyncIterator]();
  const first = await it.next();
  if (first.done) return { hasHeader: false, headers: [...NY_COLUMNS], rows: (async function* () {})() };

  const firstCells = first.value;
  const hasHeader = looksLikeHeader(firstCells);
  const width = Math.max(firstCells.length, NY_COLUMNS.length);
  let headers;
  if (hasHeader) {
    headers = firstCells.map((h) => String(h).trim());
  } else {
    headers = Array.from({ length: width }, (_, i) => NY_COLUMNS[i] || `extra_${i + 1}`);
  }
  const keys = headers.map(headerKey);
  const effectiveKeys = hasHeader ? keys : headers;

  async function* rows() {
    let line = hasHeader ? 1 : 0;
    const emit = (cells) => {
      line += 1;
      const raw = {};
      headers.forEach((h, i) => { raw[h] = cells[i] ?? ''; });
      for (let i = headers.length; i < cells.length; i++) raw[`extra_${i + 1}`] = cells[i];
      return { raw, canon: canonicalize(effectiveKeys, cells), line };
    };
    if (!hasHeader) yield emit(firstCells);
    for (;;) {
      const n = await it.next();
      if (n.done) return;
      yield emit(n.value);
    }
  }
  return { hasHeader, headers, rows: rows() };
}
