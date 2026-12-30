# LeadFinder

**Live page:** https://lead-finder.myswork14.workers.dev

Command-line tool that takes the New York Department of State **"Active Corporations: Beginning 1800"** CSV and finds the **phone number and website** of newly registered LLCs, using only official APIs and public data. It is built for a freelance web developer who calls these businesses to sell websites, so it prefers **"Not found" over a wrong number**.

No dashboard, no frontend: everything runs from the terminal.

---

## 1. Setup (beginner steps)

### 1.1 Install Node.js
1. Go to <https://nodejs.org> and download the **LTS** version (Node 20 or newer).
2. Install it (Next, Next, Finish).
3. Open a terminal (Windows: *Command Prompt* or *PowerShell*; Mac: *Terminal*) and check:
   ```
   node -v
   ```
   It must print `v20...` or higher.

### 1.2 Get the project
Clone or download this repository. In the terminal go into the folder:
```
cd path/to/lead-finder
```
(Tip: type `cd ` then drag the folder into the terminal window.)

### 1.3 Install the libraries
```
npm install
```

### 1.4 Put the CSV in `input/`
Export "Active Corporations: Beginning 1800" from data.ny.gov and put the file in `input/` (or use `--input path/to/file.csv`). The export is not included in this repository. If several CSVs are there, the one starting with `Active_Corporations` is used.
The file can have a header row or not. Without a header, the standard NY 30-column order is assumed.

### 1.5 Create your `.env` file
1. Copy `.env.example` to a new file named exactly `.env` (Windows: `copy .env.example .env`; Mac/Linux: `cp .env.example .env`).
2. Open `.env` in any text editor and paste your key after `GOOGLE_PLACES_API_KEY=`.
3. Never share `.env` and never upload it anywhere.

### 1.6 Create the Google Places API key
1. Open <https://console.cloud.google.com> and sign in.
2. Top bar → project picker → **New Project** → name it `lead-finder` → **Create**, then select it.
3. Menu → **APIs & Services → Library** → search **"Places API (New)"** → **Enable**. (Choose the one marked *New*, not the legacy "Places API".)
4. Menu → **Billing** → link a billing account (a card is required; Google gives some free monthly usage, but the API will not work without billing).
5. Menu → **APIs & Services → Credentials → Create credentials → API key**. Copy the key.
6. Recommended: click the key → **API restrictions** → *Restrict key* → select **Places API (New)**. Also set a **budget alert** under Billing → Budgets & alerts so a mistake can never surprise you.
7. Paste the key into `.env`.

### 1.7 (Optional) Anthropic key for `--ai`
Only needed for the `--ai` fallback (Claude with web search). Create a key at <https://console.anthropic.com> → API Keys, and put it after `ANTHROPIC_API_KEY=` in `.env`. It costs extra per row, so leave it off until you want it.

---

## 2. Commands

Always start with a free **dry run**; it prints how many rows would be processed and the estimated cost, and calls no API:
```
npm start -- --dry-run --days 60
```
Small first real run (about 20 rows):
```
npm start -- --days 60 --limit 20
```
Realistic run for web-design niches:
```
npm start -- --days 90 --limit 200 --niches roofing,salon,restaurant,cleaning,construction
```
With the optional AI fallback:
```
npm start -- --days 60 --limit 50 --ai
```
Run the tests:
```
npm test
```

Before every real run the tool shows the estimated cost and asks `Continue? (y/N)`. Add `--yes` to skip the question.

### All options
| Option | Meaning |
|---|---|
| `--days N` | Only LLCs filed in the last N days (default 60) |
| `--limit N` | Process at most N rows, **newest first** (cost control) |
| `--county NAME` | Only one county, e.g. `--county Nassau` |
| `--niches a,b` | `dental, roofing, plumbing, salon, barber, restaurant, cafe, cleaning, construction, trucking, law, consulting, medical, therapy, auto, fitness, other` |
| `--entity-type TEXT` | Default `DOMESTIC LIMITED LIABILITY COMPANY`; `ALL` disables the filter |
| `--ai` | Add Claude web-search fallback (off by default) |
| `--dry-run` | Free filters only, no API calls, nothing written |
| `--yes` / `-y` | Skip the confirmation prompt |
| `--min-confidence X` | Lowest confidence allowed into `hot-leads.csv` / `bad-website-leads.csv` (`HIGH`, `MEDIUM` default, `LOW`) |
| `--concurrency N` | Parallel lookups (default 5) |
| `--refresh` | Ignore cached row results (cached API responses are still reused) |
| `--input FILE`, `--output DIR`, `--config FILE`, `--today YYYY-MM-DD` | Paths / testing |

### Tuning the filters
`config.json` holds the junk-name keywords (holding, property, investment, capital, trust, realty...), niche keywords, the directory/social domains that are rejected as "websites", the registered-agent / virtual-office list, match thresholds and the price table used for the estimate. Edit it freely.

---

## 3. What happens to each row

1. **Free pre-filter**: date window, entity type, county, junk names (holding/property/etc.), numbered or address-style names like `257 FERNSIDE LLC`, niche detection from the name.
2. **NPI Registry** (free, healthcare-type names only): searches the owner name + city/state, and the organization name.
3. **Google Places (New)**: Text Search `"{business name} {city} {state}"`, then a fallback with `"{owner name} {street} {city} {state}"`. The cheap text search is used to check the match first; the paid Place Details call (phone + website) is made only for listings that passed the match check.
4. **Optional AI** (`--ai`): Claude with web search, forced to return strict JSON, `null` when unsure. Validated before use.
5. **Stops as soon as confidence is HIGH.**
6. **Website check**: follows redirects, 10 s timeout, rejects Yelp / Facebook / YellowPages / Bizapedia / OpenCorporates and similar pages, rejects parked domains, records HTTPS, mobile viewport, CMS and quality hints. If nothing is found, the website column says exactly `No website`.

Every lookup is stored in `output/cache.json`, so the same business is never paid for twice, and if a run crashes (or you press Ctrl+C) you just run the same command again and it resumes.

---

## 4. Output files (in `output/`)

| File | What it is |
|---|---|
| `results.csv` | **Everything**: all original columns + `niche, phone, phone_type, website, website_status, cms, confidence, source, source_url, matched_name, matched_address, checked_at, notes` |
| `hot-leads.csv` | Phone found (at your minimum confidence) **and** `No website`. **Call these first**: they need a website |
| `bad-website-leads.csv` | Phone found and the website is outdated, has no SSL, is not mobile friendly, or does not load. Pitch a redesign |
| `no-phone-postcard.csv` | No phone found; includes the owner's **mailing address** for postcards. Registered-agent / virtual-office addresses are never included |
| `cache.json` | Every lookup; makes runs resumable and free to repeat |
| `errors.log` | Failed or retried API calls (if any) |

`phone_type` is `landline`, `mobile`, `landline_or_mobile`, `voip`, `toll_free` or `unknown` (best guess from the number range; US numbers are often ambiguous).

### How to read the `confidence` column

| Value | Rule | What to do |
|---|---|---|
| **HIGH** | Business name matches **and** (address **or** owner name matches) | Safe to call |
| **MEDIUM** | Only the address **or** only the owner name matches | Call, but first confirm *"Am I speaking to [owner] of [LLC name]?"* |
| **LOW** | Weak name-only match | Kept in `results.csv` only (flagged), never in the lead lists unless `--min-confidence LOW`. Verify manually |
| **NONE** | Nothing trustworthy; `phone` = `Not found` | Use postcards / try later |

Registered-agent and virtual-office addresses (LegalZoom, Incfile, Northwest Registered Agent, UPS Store, Regus, PMB boxes, P.O. boxes, well-known agent addresses in DE/WY/NY...) are detected, **never used for matching**, and mentioned in `notes`. The `notes` column also warns about shared phone numbers (same number matched to several LLCs), possible mobile numbers, and rejected websites.

The `website_status` column explains the website result, e.g. `Live (HTTP 200) - no SSL; not mobile friendly`, `Unreachable (HTTP 404)`, `Parked / for sale (rejected)`, `Directory/social page (rejected)`, or `No website found`.

> NPI Registry has no website field. For rows matched only through NPI, the website shows `No website` with a note that it was **not verified**: Google Places is used for the website when the key is set.

---

## 5. Realistic expectations

* **Brand-new LLCs often have no listing anywhere yet.** Many are registered months before they open or advertise. Expect a modest hit rate, and a much better one with older registrations, so use **`--days 90`** (or more).
* Many rows are holding companies, home-based freelancers and one-person shells. The niche filter (`--niches`) concentrates your budget on businesses that actually need websites.
* Home-based service businesses hide their address on Google, so they often come out **MEDIUM** or **LOW** rather than HIGH. That is the safety net working, not a bug.
* A missing number costs you nothing; a wrong number wastes calls and can annoy a stranger. When in doubt the tool says `Not found`.
* Always start with `--limit 20`, check the results, then scale up.
* Cost figures are **estimates** from the price table in `config.json`. Check Google's current Places pricing and set a budget alert.

---

## 6. Compliance (read before contacting anyone)

This tool only uses official APIs (Google Places, NPI Registry, optionally the Anthropic API) and public data. It does **not** scrape Google Search, Google AI Mode, Facebook or LinkedIn, and you should not add that.

This is general information, **not legal advice**:

* **CAN-SPAM (cold email, US):** no misleading headers or subject lines, include your real physical postal address, include a clear opt-out and honor it within 10 business days, and identify the message as an ad where required.
* **TCPA (calls and texts, US):** no auto-dialers, pre-recorded/artificial-voice calls or text messages to mobile numbers **without prior express written consent**. Dial manually. Treat `mobile` and `landline_or_mobile` numbers with extra care and never text them cold.
* **National Do Not Call Registry:** check numbers at <https://www.donotcall.gov> (telemarketers must scrub against it). Keep your own internal do-not-call list and honor "stop calling me" requests immediately.
* **B2B live calls** to businesses are generally allowed under federal rules, but state rules differ (several states have their own registries or rules). Home-based businesses using a personal phone are a grey area, another reason to confirm identity on MEDIUM matches.
* Respect the terms of the APIs you use (for example Google's rules on storing and reusing Places data).

A short reminder is printed at the end of every run.

---

## 7. Project layout

```
lead-finder/
  package.json  .env.example  README.md  config.json
  enrich.js                main script + per-row pipeline
  src/
    csv.js                 streaming CSV reader, header auto-detect
    prefilter.js           date / entity / county / junk / niche
    matching.js            name, address, owner matching + confidence
    phone.js               libphonenumber-js, (XXX) XXX-XXXX
    sources/places.js      Google Places API (New)
    sources/npi.js         NPI Registry
    sources/aiSearch.js    optional Claude web search (--ai)
    websiteCheck.js        site classification
    cache.js               output/cache.json
    export.js              CSV writers
    util.js                config, retries (exponential backoff), rate limiting, logging, cost estimate
  input/  output/  tests/
```

## 8. Troubleshooting
* `Google Places refused the request (HTTP 403)`: Places API (New) not enabled, billing off, or key restricted to another API. The run stops immediately instead of wasting rows.
* `No input CSV found`: put the CSV in `input/`.
* Everything is `Not found`: normal for very fresh LLCs; try `--days 90`, or check `output/errors.log`.
* Re-run any time; finished rows come from `cache.json` for free. Delete `output/cache.json` only if you want to pay for fresh lookups.
