# SEO content pages: implementation instructions (revised)

Revised from Muse's original plan after checking each claim against the app.
Changes from the original are summarized at the end.

## Goal
Add static SEO content pages to fidelialedger.org targeting search terms
small-church treasurers actually search. Each page targets ONE search term,
with that term in the URL, title, H1, and first paragraph.

**Ship page 1 by itself first** (statements are due by Jan 31 and indexing
takes days to weeks). Pages 2–4 follow in January.

## Pages (in this order)

### 1. /year-end-giving-statements  (PRIORITY)
- Title: `Year-End Giving Statements for Churches — Free | Fidelia Ledger`
- Meta description: `Make year-end giving statements for every donor in minutes, not weeks. Free for churches. Records stay encrypted in your church's own Dropbox or Google Drive.`
- H1: `Year-End Giving Statements for Churches`
- Also use naturally in the copy: "contribution statements", "donation receipts".
- Outline (~400–500 words):
  - Pain point: every December/January the volunteer treasurer rebuilds a year
    of offerings from spreadsheets, envelope records and Zelle/PayPal
    screenshots to make donor statements before Jan 31.
  - How Fidelia works: offerings recorded each week (cash, checks, Zelle and
    PayPal screenshots read on your own computer), donor totals add up automatically.
  - At year end: a statement for each donor, exported as PDF to print or to
    email yourself. **Do not promise built-in email sending** (it is not
    generally available).
  - What's on the statement: the donor's gifts for the year by date and fund,
    and church name/address/signer. **The letter text is the church's own**
    (editable template), so the treasurer adds whatever wording the church uses
    for donors' tax records. Do not claim the software makes tax-compliant receipts.
  - Privacy: encrypted in the browser, stored in the church's own Dropbox or
    Google Drive; we never see donor data. Free, no install.
  - FAQ (3–4): Is it free? Do I need to install anything? Can I import last
    year's spreadsheet (yes: donor CSV and batch CSV import)? What if we only start mid-year?
  - CTAs (same as About): "Try the demo" → `/?demo`, "Set up your church" → `/`.

### 2. /church-offering-counting-software
- Title: `Free Church Offering Counting Software | Fidelia Ledger`
- Meta description: `Count Sunday offerings, split by fund, and keep donor records automatically. Free church offering counting software — no install, data stays in your church's own cloud storage.`
- H1: `Free Church Offering Counting Software`
- Outline: Sunday counting (cash/checks/envelopes), fund splits and
  designations, batch totals by fund and method, printable summary sheet with
  "Counted by / Verified by" signature lines, audit log of who entered or
  changed what (these are two separate features — describe separately),
  Zelle/PayPal screenshot reading, donor totals feeding year-end statements,
  privacy/free/no install, FAQ, CTAs. Link to page 1.

### 3. /zelle-offering-tracking
- Title: `Track Zelle & PayPal Offerings for Your Church | Fidelia Ledger`
- Meta description: `Record Zelle and PayPal offerings without typing: Fidelia reads the screenshot and suggests the matching donor. Free for churches.`
- H1: `Track Zelle and PayPal Offerings Without the Typing`
- Outline: the screenshot-to-spreadsheet pain; drop or tap-to-pick a Zelle
  or PayPal screenshot; text is read on your own computer (nothing uploaded);
  Fidelia suggests the matching donor, treasurer confirms; privacy, FAQ, CTAs.
  **No bank reconciliation claim** (not a feature).

### 4. /church-donor-management-software
- Title: `Free Church Donor Management Software | Fidelia Ledger`
- Meta description: `Donor records, pledge tracking, and giving statements for small churches. Free, no install, encrypted in your church's own Dropbox or Google Drive.`
- H1: `Free Church Donor Management Software`
- Outline: donor records, pledges, giving history by fund, CSV import from
  Excel/Sheets, roles (admin/bookkeeper/viewer), comparison angle: no monthly
  fee and data not on a vendor's server (**no competitor names or prices**
  unless verified), FAQ, CTAs. **No households** (not a feature).

## Technical requirements
1. **Static HTML built like `about.html` / `faq.html`**: add each page as a
   Vite `rollupOptions.input` in `vite.config.ts` (not `public/`, which skips
   Tailwind). Same header/footer/style as About and FAQ. No app code.
2. **Per page:** unique title, meta description, canonical, og:title /
   og:description / og:url / og:type, twitter tags.
3. **og:image:** one site-wide 1200×630 image (logo + tagline) at an
   **absolute URL** (`https://fidelialedger.org/...`), `twitter:card` =
   `summary_large_image`. Use it on the homepage, About, FAQ and all content
   pages (About's current relative `/landing/batch.jpg` should be replaced).
4. **FAQPage JSON-LD** on /faq and each content page's FAQ (low priority:
   Google rarely shows FAQ rich results for general sites now).
5. **Sitemap:** add each new URL to `public/sitemap.xml`.
6. **Internal links:** the homepage `/` is the app (empty HTML shell), so it
   has no footer. Add a "Guides" footer section to About, FAQ and each content
   page, and cross-link content pages.
7. **Images:** 1–2 per page with descriptive alt text. Existing:
   `public/landing/` (batch, summary-sheet, report, dashboard, offering).
   New screenshots needed from the demo: a statement PDF, a Zelle import.
8. **No tracking, analytics or third-party scripts.**
9. **Honest copy:** free for churches, ministries and other noncommercial use;
   encrypted in the browser and kept in the church's own Dropbox or Google
   Drive; no install; works in a modern browser.

## Tone
Written for a volunteer church treasurer. Plain language, concrete numbers
where true, no superlatives. **No author/personal story**: keep the About
page's neutral wording ("started as the bookkeeping tool for one church's
offering counters and treasurers") if an origin line is wanted.

## After deploy (owner)
- Search Console: URL Inspection → Request Indexing for each new page.
- View source on each page to confirm the text is in the HTML.

## Changes from the original plan
- Removed built-in email sending (not generally available); PDF export instead.
- Statement tax wording is the treasurer's, via the editable letter template.
- Removed households and bank reconciliation (not features).
- Audit log and Counted/Verified signature lines described separately.
- Links go in About/FAQ/content-page footers (the homepage has no HTML footer).
- Pages built as Vite inputs; og:image must be an absolute URL.
- CTAs match About: "Try the demo" and "Set up your church".
- Author story removed.
- Page 1 ships alone first.
