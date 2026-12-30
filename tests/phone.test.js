import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhone, formatUS } from '../src/phone.js';

test('normalizes common US formats to (XXX) XXX-XXXX', () => {
  for (const raw of ['(646) 382-0139', '646-382-0139', '+1 646 382 0139', '1.646.382.0139', '6463820139', '646 382 0139 ext 12']) {
    const p = normalizePhone(raw);
    assert.equal(p.valid, true, raw);
    assert.equal(p.formatted, '(646) 382-0139', raw);
    assert.equal(p.e164, '+16463820139');
  }
});

test('rejects junk and non-US numbers', () => {
  for (const raw of ['', null, undefined, '123', '000-000-0000', '+44 20 7946 0958', 'call us', '(111) 111-1111']) {
    assert.equal(normalizePhone(raw).valid, false, String(raw));
  }
});

test('reports a phone type', () => {
  assert.ok(['landline_or_mobile', 'landline', 'mobile', 'voip', 'unknown'].includes(normalizePhone('516-742-1000').type));
  assert.equal(formatUS('+16463820139'), '(646) 382-0139');
});
