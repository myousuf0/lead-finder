import axios from 'axios';
import * as cheerio from 'cheerio';

export const NO_WEBSITE = 'No website';

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}

const domainMatches = (host, list) => list.some((d) => host === d || host.endsWith(`.${d}`));

/** Social / directory / listing pages are not a business's own website. */
export function isDirectoryUrl(url, config) {
  const host = hostOf(url);
  return !!host && domainMatches(host, config.directoryDomains);
}

export function normalizeUrl(u) {
  if (!u) return null;
  let s = String(u).trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  try { return new URL(s).toString(); } catch { return null; }
}

const CMS_RULES = [
  ['WordPress', /wp-content|wp-includes|wordpress/i],
  ['Wix', /wix\.com|wixstatic|X-Wix/i],
  ['Squarespace', /squarespace/i],
  ['Shopify', /cdn\.shopify|shopify/i],
  ['Weebly', /weebly/i],
  ['GoDaddy Builder', /godaddy|secureserver\.net|websitebuilder/i],
  ['Webflow', /webflow/i],
  ['Joomla', /joomla/i],
  ['Drupal', /drupal/i],
  ['Duda', /dudaone|multiscreensite|duda\.co/i],
  ['Google Sites', /sites\.google\.com/i]
];

/**
 * Pure HTML analysis (no network) so it can be unit tested.
 * Returns { viewport, cms, outdatedReasons[], parked, copyrightYear }
 */
export function analyzeHtml(html, config, nowYear = new Date().getFullYear()) {
  const body = String(html ?? '');
  const $ = cheerio.load(body);
  const vp = ($('meta[name="viewport"]').attr('content') || '').toLowerCase();
  const viewport = /width\s*=\s*device-width/.test(vp);

  const generator = $('meta[name="generator"]').attr('content') || '';
  let cms = 'Unknown';
  const haystack = `${generator} ${body.slice(0, 200000)}`;
  for (const [name, re] of CMS_RULES) if (re.test(haystack)) { cms = name; break; }
  if (cms === 'Unknown' && generator) cms = generator.split(/[\s,]/)[0];

  const outdated = [];
  const text = $('body').text().replace(/\s+/g, ' ');
  const years = [...`${text} ${body.slice(-6000)}`.matchAll(/(?:©|&copy;|copyright)\s*(?:\(c\)\s*)?(?:\d{4}\s*[-–]\s*)?(\d{4})/gi)].map((m) => +m[1]).filter((y) => y > 1995 && y <= nowYear + 1);
  const copyrightYear = years.length ? Math.max(...years) : null;
  if (copyrightYear && copyrightYear <= nowYear - 3) outdated.push(`copyright ${copyrightYear}`);
  if ($('marquee, blink, frameset, frame').length) outdated.push('legacy HTML tags');
  if ($('font').length >= 3) outdated.push('<font> tags');
  if (/\.swf\b|application\/x-shockwave-flash/i.test(body)) outdated.push('Flash');
  if (/<!doctype[^>]*(html 4|xhtml 1)/i.test(body.slice(0, 600))) outdated.push('old doctype');
  if (/jquery[-.\/]?(1\.[0-9]|2\.[0-9])/i.test(body)) outdated.push('old jQuery');

  const lower = `${$('title').text()} ${text}`.toLowerCase().slice(0, 6000);
  const parked = (config.parkedPhrases || []).some((p) => lower.includes(p.toLowerCase())) && text.length < 2500;
  return { viewport, cms, outdatedReasons: outdated, parked, copyrightYear };
}

/**
 * Loads a site (redirects, 10 s timeout) and classifies it.
 * status: ok | blocked | unreachable | parked | directory | invalid
 */
export async function checkWebsite(rawUrl, { config, http = axios, timeoutMs = 10000, nowYear = new Date().getFullYear() } = {}) {
  const url = normalizeUrl(rawUrl);
  if (!url) return { status: 'invalid', url: null, label: 'Invalid URL', flags: {} };
  if (isDirectoryUrl(url, config)) return { status: 'directory', url, label: 'Directory/social page (rejected)', flags: {} };

  const attempt = async (u) => http.get(u, {
    timeout: timeoutMs,
    signal: AbortSignal.timeout(timeoutMs),
    maxRedirects: 5,
    validateStatus: () => true,
    responseType: 'text',
    transformResponse: (r) => r,
    maxContentLength: 3 * 1024 * 1024,
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LeadFinderBot/1.0)', Accept: 'text/html,application/xhtml+xml' }
  });

  let res;
  let lastErr;
  const tries = [url];
  if (url.startsWith('https://')) tries.push(url.replace('https://', 'http://'));
  else tries.push(url.replace('http://', 'https://'));
  for (const u of tries) {
    try { res = await attempt(u); lastErr = null; if (res.status < 500) break; } catch (e) { lastErr = e; res = null; }
  }
  if (!res) {
    const why = lastErr?.code || lastErr?.name || 'error';
    return { status: 'unreachable', url, httpStatus: null, label: `Unreachable (${why})`, flags: { unreachable: true } };
  }

  const finalUrl = res.request?.res?.responseUrl || res.request?._redirectable?._currentUrl || res.config?.url || url;
  const httpStatus = res.status;
  const https = String(finalUrl).startsWith('https://');
  if (isDirectoryUrl(finalUrl, config)) return { status: 'directory', url: finalUrl, httpStatus, label: 'Redirects to directory/social page (rejected)', flags: {} };
  const finalHost = hostOf(finalUrl);
  if (domainMatches(finalHost, config.parkedHosts || [])) return { status: 'parked', url: finalUrl, httpStatus, label: 'Parked / for sale (rejected)', flags: {} };
  if ([401, 403, 429, 999].includes(httpStatus)) return { status: 'blocked', url: finalUrl, httpStatus, https, label: `Blocked by site (HTTP ${httpStatus}), could not assess`, cms: 'Unknown', flags: { noSsl: !https } };
  if (httpStatus >= 400) return { status: 'unreachable', url: finalUrl, httpStatus, label: `Unreachable (HTTP ${httpStatus})`, flags: { unreachable: true } };

  const a = analyzeHtml(res.data, config, nowYear);
  if (a.parked) return { status: 'parked', url: finalUrl, httpStatus, label: 'Parked / placeholder (rejected)', flags: {} };

  const flags = { noSsl: !https, notMobile: !a.viewport, outdated: a.outdatedReasons.length > 0 };
  const hints = [];
  if (flags.noSsl) hints.push('no SSL');
  if (flags.notMobile) hints.push('not mobile friendly');
  if (flags.outdated) hints.push(`outdated (${a.outdatedReasons.join(', ')})`);
  return {
    status: 'ok', url: finalUrl, httpStatus, https, viewport: a.viewport, cms: a.cms, flags,
    label: `Live (HTTP ${httpStatus})${hints.length ? ` - ${hints.join('; ')}` : ' - looks fine'}`
  };
}

export const isBadSite = (check) => !!check && check.status === 'ok' && !!(check.flags.noSsl || check.flags.notMobile || check.flags.outdated);
