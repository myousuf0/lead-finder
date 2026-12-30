import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from './helpers.js';
import {
  normalizeName, nameSimilarity, addressMatch, normalizeStreet, makeAgentDetector, ownerMatch, looksLikePerson,
  buildProfile, scoreCandidate
} from '../src/matching.js';

const detector = makeAgentDetector(config);

test('name normalization strips punctuation and legal suffixes', () => {
  assert.equal(normalizeName("Joe's Pizza, L.L.C."), 'JOES PIZZA');
  assert.equal(normalizeName('The Best Cleaning LLC'), 'BEST CLEANING');
  assert.equal(normalizeName('Smith & Sons Roofing Inc.'), 'SMITH AND SONS ROOFING');
  assert.equal(normalizeName('ABC  Auto   CORP'), 'ABC AUTO');
});

test('fuzzy name matching', () => {
  assert.equal(nameSimilarity('GREEN LEAF CLEANING LLC', 'Green Leaf Cleaning'), 1);
  assert.ok(nameSimilarity('GREEN LEAF CLEANING LLC', 'Green Leaf Cleaning Services') >= 0.85);
  assert.ok(nameSimilarity('JOES PIZZA LLC', "Joe's Pizza & Grill") >= 0.6);
  assert.ok(nameSimilarity('GREEN LEAF CLEANING LLC', 'Blue Ocean Plumbing') < 0.4);
  assert.ok(nameSimilarity('DAWESTINE LLC', 'Antoniel Cenat') < 0.4);
  assert.equal(nameSimilarity('', 'x'), 0);
});

test('address matching handles abbreviations, units and zip', () => {
  assert.equal(normalizeStreet('114 North Bayview Avenue'), '114 N BAYVIEW AVE');
  assert.equal(addressMatch('114 North Bayview Avenue, Freeport, NY 11520', '114 N Bayview Ave, Freeport, NY 11520, USA'), true);
  assert.equal(addressMatch({ street: '114 North Bayview Avenue', city: 'Freeport', zip: '11520' }, '114 N Bayview Ave Apt 2, Freeport, NY 11520'), true);
  assert.equal(addressMatch('114 N Bayview Ave, Freeport, NY 11520', '116 N Bayview Ave, Freeport, NY 11520'), false);
  assert.equal(addressMatch('114 N Bayview Ave, Freeport, NY 11520', '114 Main St, Freeport, NY 11520'), false);
  assert.equal(addressMatch('114 N Bayview Ave, Freeport, NY 11520', '114 N Bayview Ave, Freeport, NY 11521'), false);
});

test('registered agent / virtual office addresses are detected', () => {
  assert.ok(detector.isAgentAddress({ street: '30 N GOULD STREET', street2: 'Suite R' }));
  assert.ok(detector.isAgentAddress({ street: '30 SO. 15TH STREET, SUITE 1550', street2: 'PMB 725874' }));
  assert.ok(detector.isAgentAddress('1234 Main St, The UPS Store #55'));
  assert.ok(detector.isAgentAddress({ street: '123 Park Ave', street2: 'Regus Business Centre' }));
  assert.ok(detector.isAgentAddress({ street: 'PO Box 55' }));
  assert.equal(detector.isAgentAddress({ street: '114 North Bayview Avenue' }), null);
  assert.ok(detector.isAgentName('LegalZoom.com, Inc.'));
  assert.ok(detector.isAgentName('Northwest Registered Agent LLC'));
  assert.equal(detector.isAgentName('Antoniel Cenat'), null);
});

test('owner matching needs first and last name', () => {
  assert.equal(ownerMatch('Antoniel Cenat', 'Antoniel Cenat Photography'), true);
  assert.equal(ownerMatch('Antoniel Cenat', 'Cenat Photography'), false);
  assert.equal(ownerMatch('Cenat, Antoniel', 'Dr Antoniel M Cenat DDS'), true);
  assert.equal(looksLikePerson('Antoniel Cenat'), true);
  assert.equal(looksLikePerson('AA Global Enterprises LLC'), false);
});

const canon = (over = {}) => ({
  dos_id: '1', current_entity_name: 'GREEN LEAF CLEANING LLC', county: 'Nassau', dos_process_name: 'Maria Lopez',
  dos_process_address_1: '25 Elm Street', dos_process_address_2: '', dos_process_city: 'Hempstead', dos_process_state: 'NY', dos_process_zip: '11550',
  chairman_name: '', location_name: '', registered_agent_name: '', ...over
});

test('confidence scoring: HIGH / MEDIUM / LOW / NONE', () => {
  const p = buildProfile(canon(), config);
  const s = (cand) => scoreCandidate(p, cand, config);

  assert.equal(s({ name: 'Green Leaf Cleaning', address: '25 Elm St, Hempstead, NY 11550, USA' }).confidence, 'HIGH');
  assert.equal(s({ name: 'Green Leaf Cleaning', address: '999 Other Rd, Hempstead, NY 11550, USA', ownerText: 'Maria Lopez' }).confidence, 'HIGH');
  assert.equal(s({ name: 'Totally Different Name', address: '25 Elm St, Hempstead, NY 11550, USA' }).confidence, 'MEDIUM');
  assert.equal(s({ name: 'Maria Lopez Services', address: '5 Far Ave, Albany, NY 12207, USA' }).confidence, 'MEDIUM');
  assert.equal(s({ name: 'Green Leaf Cleaning', address: '999 Other Rd, Hempstead, NY 11550, USA' }).confidence, 'LOW');
  assert.equal(s({ name: 'Blue Ocean Plumbing', address: '1 Sea Rd, Hempstead, NY 11550, USA' }).confidence, 'NONE');
  assert.equal(s({ name: 'Green Leaf Cleaning', address: '25 Elm St, Austin, TX 73301, USA' }).confidence, 'NONE');
  assert.equal(s({ name: 'Green Leaf Cleaning', address: '999 Other Rd, Hempstead, NY 11550, USA', ambiguous: true, ownerText: 'Maria Lopez' }).confidence, 'LOW');
});

test('never matches on a registered agent address', () => {
  const p = buildProfile(canon({ dos_process_name: 'AA Global Enterprises LLC', dos_process_address_1: '30 N GOULD STREET', dos_process_address_2: 'Suite R', dos_process_city: 'SHERIDAN', dos_process_state: 'WY', dos_process_zip: '82801' }), config);
  assert.equal(p.addresses.length, 0);
  assert.equal(p.flaggedAddresses.length, 1);
  assert.ok(p.warnings.some((w) => /registered agent/i.test(w)));
  const r = scoreCandidate(p, { name: 'Some Other Business', address: '30 N Gould St, Sheridan, WY 82801, USA' }, config);
  assert.equal(r.confidence, 'NONE');
  const r2 = scoreCandidate(p, { name: 'Green Leaf Cleaning', address: '30 N Gould St, Sheridan, WY 82801, USA' }, config);
  assert.equal(r2.addrMatch, false);
});

test('a candidate whose own address is a virtual office cannot match by address', () => {
  const p = buildProfile(canon({ dos_process_address_1: '500 Mail St', dos_process_address_2: 'PMB 12' }), config);
  assert.equal(p.addresses.length, 0);
});
