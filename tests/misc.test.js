import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Cache } from '../src/cache.js';
import { toCsv, csvEscape } from '../src/export.js';
import { validateAiJson, extractJson } from '../src/sources/aiSearch.js';
import { withRetry } from '../src/util.js';

test('cache persists and resumes', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lf-')), 'cache.json');
  const c = new Cache(file).load();
  let calls = 0;
  assert.equal(await c.wrap('k', async () => { calls += 1; return { a: 1 }; }), c.peek('k'));
  c.flush();
  const c2 = new Cache(file).load();
  assert.deepEqual(await c2.wrap('k', async () => { calls += 1; return 'nope'; }), { a: 1 });
  assert.equal(calls, 1);
});

test('csv escaping', () => {
  assert.equal(csvEscape('a,b'), '"a,b"');
  assert.equal(csvEscape('say "hi"'), '"say ""hi"""');
  assert.equal(toCsv(['x', 'y'], [{ x: 1, y: 'a,b' }]), 'x,y\r\n1,"a,b"\r\n');
});

test('AI JSON validation is strict', () => {
  const good = { business_name_found: 'X', phone: '(646) 382-0139', website: null, address_found: null, source_urls: ['https://example.com'], reasoning: 'ok' };
  assert.equal(validateAiJson(good).ok, true);
  assert.equal(validateAiJson({ ...good, phone: '123' }).ok, false);
  assert.equal(validateAiJson({ ...good, website: 'not a url' }).ok, false);
  assert.equal(validateAiJson({ ...good, source_urls: 'x' }).ok, false);
  const { reasoning, ...missing } = good;
  assert.equal(validateAiJson(missing).ok, false);
  assert.equal(validateAiJson({ ...good, source_urls: [] }).value.phone, null);
  assert.deepEqual(extractJson('Sure!\n```json\n{"a": "}"}\n```'), { a: '}' });
  assert.equal(extractJson('no json'), null);
});

test('withRetry retries transient errors only', async () => {
  let n = 0;
  const r = await withRetry(async () => { n += 1; if (n < 3) { const e = new Error('x'); e.response = { status: 503 }; throw e; } return 'ok'; }, { baseMs: 1 });
  assert.equal(r, 'ok'); assert.equal(n, 3);
  let m = 0;
  await assert.rejects(withRetry(async () => { m += 1; const e = new Error('x'); e.response = { status: 400 }; throw e; }, { baseMs: 1 }));
  assert.equal(m, 1);
});
