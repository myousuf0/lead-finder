import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from './helpers.js';
import { createPrefilter, detectNiche, junkReason, parseDate } from '../src/prefilter.js';

const row = (over = {}) => ({ initial_dos_filing_date: '11/01/2026', entity_type: 'DOMESTIC LIMITED LIABILITY COMPANY', county: 'Nassau', current_entity_name: 'DAWESTINE LLC', ...over });

test('date parsing', () => {
  assert.equal(parseDate('11/01/2026').toISOString().slice(0, 10), '2026-11-01');
  assert.equal(parseDate('13/45/2026'), null);
  assert.equal(parseDate('garbage'), null);
});

test('date window, entity type and county filters', () => {
  const f = createPrefilter({ days: 60, today: '2026-12-05', county: 'nassau' }, config);
  assert.equal(f.check(row()).pass, true);
  assert.equal(f.check(row({ initial_dos_filing_date: '08/01/2026' })).pass, false);
  assert.equal(f.check(row({ entity_type: 'DOMESTIC BUSINESS CORPORATION' })).pass, false);
  assert.equal(f.check(row({ county: 'Kings' })).pass, false);
  assert.equal(f.stats.passed, 1);
});

test('junk names are removed', () => {
  for (const n of ['SMITH HOLDINGS LLC', 'ABC PROPERTIES LLC', 'XYZ INVESTMENT GROUP LLC', 'BLUE CAPITAL LLC', 'FAMILY TRUST LLC', 'MAIN REALTY LLC', '257 FERNSIDE LLC', '100 JAY STREET 25D LLC', '1 SIX 3 NINE LLC']) {
    assert.ok(junkReason(n, detectNiche(n, config), config), n);
  }
  for (const n of ['DAWESTINE LLC', 'GREEN LEAF CLEANING LLC', '24 7 PLUMBING LLC']) {
    assert.equal(junkReason(n, detectNiche(n, config), config), null, n);
  }
});

test('niche detection', () => {
  const cases = { 'BRIGHT SMILE DENTAL LLC': 'dental', 'TOP ROOFING LLC': 'roofing', 'ACE PLUMBING LLC': 'plumbing', 'LUXE HAIR SALON LLC': 'salon', "SAL'S BARBER SHOP LLC": 'barber', 'TASTY PIZZA LLC': 'restaurant', 'MORNING COFFEE LLC': 'cafe', 'SPARKLE CLEANING LLC': 'cleaning', 'RELIABLE CONSTRUCTION LLC': 'construction', 'FAST TRUCKING LLC': 'trucking', 'DOE LAW LLC': 'law', 'APEX CONSULTING LLC': 'consulting', 'CITY MEDICAL PLLC': 'medical', 'MIND THERAPY LLC': 'therapy', 'JOES AUTO REPAIR LLC': 'auto', 'IRON GYM LLC': 'fitness', 'DAWESTINE LLC': 'other' };
  for (const [n, niche] of Object.entries(cases)) assert.equal(detectNiche(n, config), niche, n);
});

test('niches option filters rows', () => {
  const f = createPrefilter({ days: 60, today: '2026-12-05', niches: ['roofing'] }, config);
  assert.equal(f.check(row({ current_entity_name: 'TOP ROOFING LLC' })).pass, true);
  assert.equal(f.check(row({ current_entity_name: 'DAWESTINE LLC' })).pass, false);
});
