import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from './helpers.js';
import { isDirectoryUrl, analyzeHtml, checkWebsite, normalizeUrl, isBadSite } from '../src/websiteCheck.js';

test('directory and social pages are rejected as websites', () => {
  for (const u of ['https://www.yelp.com/biz/foo', 'https://facebook.com/foo', 'http://m.facebook.com/foo', 'https://www.yellowpages.com/x', 'https://www.bizapedia.com/x', 'https://opencorporates.com/x', 'https://instagram.com/foo']) assert.equal(isDirectoryUrl(u, config), true, u);
  assert.equal(isDirectoryUrl('https://greenleafcleaning.com', config), false);
  assert.equal(normalizeUrl('example.com'), 'http://example.com/');
});

test('html analysis: mobile, CMS, outdated', () => {
  const modern = analyzeHtml('<html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link href="/wp-content/x.css"></head><body><p>Hello</p><footer>© 2026 Foo</footer></body></html>', config, 2026);
  assert.equal(modern.viewport, true);
  assert.equal(modern.cms, 'WordPress');
  assert.equal(modern.outdatedReasons.length, 0);
  const old = analyzeHtml('<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN"><html><body><marquee>hi</marquee><footer>Copyright 2016 Foo</footer></body></html>', config, 2026);
  assert.equal(old.viewport, false);
  assert.ok(old.outdatedReasons.length >= 2);
  const parked = analyzeHtml('<html><title>x</title><body>This domain is for sale</body></html>', config);
  assert.equal(parked.parked, true);
});

const fakeHttp = (status, html, finalUrl) => ({ get: async (u) => ({ status, data: html, config: { url: u }, request: { res: { responseUrl: finalUrl || u } } }) });

test('checkWebsite classifies sites using an injected http client', async () => {
  const ok = await checkWebsite('https://good.example', { config, http: fakeHttp(200, '<html><head><meta name="viewport" content="width=device-width"></head><body>' + 'x'.repeat(3000) + '© 2026</body></html>') });
  assert.equal(ok.status, 'ok'); assert.equal(isBadSite(ok), false);
  const noSsl = await checkWebsite('http://bad.example', { config, http: fakeHttp(200, '<html><body>' + 'x'.repeat(3000) + '</body></html>') });
  assert.equal(noSsl.flags.noSsl, true); assert.equal(noSsl.flags.notMobile, true); assert.equal(isBadSite(noSsl), true);
  const dir = await checkWebsite('https://www.yelp.com/biz/x', { config, http: fakeHttp(200, '') });
  assert.equal(dir.status, 'directory');
  const redirDir = await checkWebsite('https://short.example', { config, http: fakeHttp(200, '<html></html>', 'https://www.facebook.com/page') });
  assert.equal(redirDir.status, 'directory');
  const dead = await checkWebsite('https://dead.example', { config, http: fakeHttp(404, 'nope') });
  assert.equal(dead.status, 'unreachable');
  const boom = await checkWebsite('https://down.example', { config, http: { get: async () => { const e = new Error('x'); e.code = 'ENOTFOUND'; throw e; } } });
  assert.equal(boom.status, 'unreachable');
});
