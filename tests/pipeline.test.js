import test from 'node:test';
import assert from 'node:assert/strict';
import { config, readAll, DAWESTINE_LINE } from './helpers.js';
import { Cache } from '../src/cache.js';
import { processRow } from '../enrich.js';
import { detectNiche } from '../src/prefilter.js';

const mkCtx = (sources, extra = {}) => ({
  config, cache: new Cache('/nonexistent/cache.json'), sources, opts: {}, now: () => '2026-12-05T00:00:00.000Z',
  checkSite: async () => ({ status: 'invalid', label: 'n/a', flags: {} }), ...extra
});

test('DAWESTINE LLC: owner + address match gives MEDIUM or HIGH, phone formatted, "No website"', async () => {
  const { rows } = await readAll(`${DAWESTINE_LINE}\n`);
  const source = {
    name: 'fake', async lookup() {
      return [{ source: 'Google Places', name: 'Antoniel Cenat', address: '114 N Bayview Ave, Freeport, NY 11520, USA', phone: '(646) 382-0139', website: '', websiteKnown: true, sourceUrl: 'https://maps.example/x' }];
    }
  };
  const { record } = await processRow(rows[0], detectNiche(rows[0].canon.current_entity_name, config), mkCtx([source]));
  assert.equal(record.phone, '(646) 382-0139');
  assert.equal(record.website, 'No website');
  assert.ok(['MEDIUM', 'HIGH'].includes(record.confidence), record.confidence);
  assert.equal(record.matched_name, 'Antoniel Cenat');
  assert.match(record.matched_address, /114 N Bayview Ave, Freeport/);
  assert.equal(record.niche, 'other');
});

test('a wrong-business result is never accepted', async () => {
  const { rows } = await readAll(`${DAWESTINE_LINE}\n`);
  const source = { name: 'fake', async lookup() { return [{ source: 'Google Places', name: 'Unrelated Plumbing', address: '5 Elm St, Albany, NY 12207, USA', phone: '(518) 555-0100', website: 'https://x.example', websiteKnown: true }]; } };
  const { record } = await processRow(rows[0], 'other', mkCtx([source]));
  assert.equal(record.phone, 'Not found');
  assert.equal(record.confidence, 'NONE');
  assert.equal(record.website, 'No website');
});

test('stops at HIGH: later sources are not called', async () => {
  const text = '9,GREEN LEAF CLEANING LLC,11/02/2026,Nassau,New York,DOMESTIC LIMITED LIABILITY COMPANY,Maria Lopez,25 Elm Street,,Hempstead,NY,11550\n';
  const { rows } = await readAll(text);
  let secondCalled = false;
  const first = { name: 'a', async lookup() { return [{ source: 'Google Places', name: 'Green Leaf Cleaning', address: '25 Elm St, Hempstead, NY 11550, USA', phone: '5165551234', website: 'https://greenleaf.example', websiteKnown: true }]; } };
  const second = { name: 'b', async lookup() { secondCalled = true; return []; } };
  const ctx = mkCtx([first, second], { checkSite: async () => ({ status: 'ok', url: 'https://greenleaf.example/', cms: 'WordPress', label: 'Live (HTTP 200) - no SSL', flags: { noSsl: true } }) });
  const { record } = await processRow(rows[0], 'cleaning', ctx);
  assert.equal(secondCalled, false);
  assert.equal(record.confidence, 'HIGH');
  assert.equal(record.cms, 'WordPress');
  assert.equal(record._badSite, true);
});

test('registered-agent address in the filing is not used for matching, and results are cached', async () => {
  const line = '10,SOME SHOP LLC,11/02/2026,Kings,New York,DOMESTIC LIMITED LIABILITY COMPANY,AA Global Enterprises LLC,30 N GOULD STREET,Suite R,SHERIDAN,WY,82801';
  const { rows } = await readAll(`${line}\n`);
  let calls = 0;
  const src = { name: 'fake', async lookup() { calls += 1; return [{ source: 'Google Places', name: 'Gould Street Cafe', address: '30 N Gould St, Sheridan, WY 82801, USA', phone: '3075551234', websiteKnown: true }]; } };
  const ctx = mkCtx([src]);
  const { record } = await processRow(rows[0], 'other', ctx);
  assert.equal(record.confidence, 'NONE');
  assert.match(record.notes, /registered agent/i);
  const again = await processRow(rows[0], 'other', ctx);
  assert.equal(again.cached, true);
  assert.equal(calls, 1);
});

test('a source error is logged in notes and does not crash the row', async () => {
  const { rows } = await readAll(`${DAWESTINE_LINE}\n`);
  const bad = { name: 'broken', async lookup() { throw new Error('boom'); } };
  const { record } = await processRow(rows[0], 'other', mkCtx([bad]));
  assert.equal(record.phone, 'Not found');
  assert.match(record.notes, /broken error/);
});
