import test from 'node:test';
import assert from 'node:assert/strict';
import { readAll, DAWESTINE_LINE, HEADER } from './helpers.js';
import { looksLikeHeader } from '../src/csv.js';

test('parses CSV without a header using the NY column order', async () => {
  const { csv, rows } = await readAll(`${DAWESTINE_LINE}\n8121494,SECOND LLC,11/02/2026,Kings,New York,DOMESTIC LIMITED LIABILITY COMPANY,Jane Roe,1 Main St,,Brooklyn,NY,11201\n`);
  assert.equal(csv.hasHeader, false);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].canon.dos_id, '8121493');
  assert.equal(rows[0].canon.current_entity_name, 'DAWESTINE LLC');
  assert.equal(rows[0].canon.initial_dos_filing_date, '11/01/2026');
  assert.equal(rows[0].canon.county, 'Nassau');
  assert.equal(rows[0].canon.dos_process_name, 'Antoniel Cenat');
  assert.equal(rows[0].canon.dos_process_address_1, '114 North Bayview Avenue');
  assert.equal(rows[0].canon.dos_process_city, 'Freeport');
  assert.equal(rows[0].canon.dos_process_zip, '11520');
  assert.equal(rows[1].canon.current_entity_name, 'SECOND LLC');
});

test('parses CSV with a header and maps CEO columns to chairman', async () => {
  const { csv, rows } = await readAll(`${HEADER}\n${DAWESTINE_LINE},Bob Boss,1 Boss Rd,,Hempstead,NY,11550\n`);
  assert.equal(csv.hasHeader, true);
  assert.equal(csv.headers[0], 'DOS ID');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].canon.current_entity_name, 'DAWESTINE LLC');
  assert.equal(rows[0].canon.chairman_name, 'Bob Boss');
  assert.equal(rows[0].raw['CEO Name'], 'Bob Boss');
  assert.equal(rows[0].raw['Current Entity Name'], 'DAWESTINE LLC');
});

test('handles quoted commas, BOM and short rows', async () => {
  const { rows } = await readAll('﻿"1","ACME, LLC","01/02/2026","Albany","New York","DOMESTIC LIMITED LIABILITY COMPANY"\n');
  assert.equal(rows[0].canon.dos_id, '1');
  assert.equal(rows[0].canon.current_entity_name, 'ACME, LLC');
  assert.equal(rows[0].canon.dos_process_name, '');
});

test('header detection', () => {
  assert.equal(looksLikeHeader(['DOS ID', 'Current Entity Name', 'Initial DOS Filing Date']), true);
  assert.equal(looksLikeHeader(['8121493', 'DAWESTINE LLC', '11/01/2026']), false);
});

test('empty input is handled', async () => {
  const { rows } = await readAll('');
  assert.equal(rows.length, 0);
});
