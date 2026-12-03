# Deploying Fidelia (browser edition)

The app is static files. There is no server to run and nothing that stores church data.

## 1. Build and host (Cloudflare Pages)

1. In Cloudflare Pages, connect the GitHub repo.
2. Build command `npm run build`, output directory `dist`, Node 20+.
3. `public/_headers` (strict Content-Security-Policy) and `public/_redirects` (SPA fallback) are deployed automatically.
4. Each branch gets a preview URL; use one as staging.
5. `public/_headers` sends HSTS for the site. Domains that only redirect (fidelialedger.com, www) don't serve those headers: turn on HSTS for each zone in Cloudflare → SSL/TLS → Edge Certificates → HTTP Strict Transport Security (max-age 12 months, include subdomains, no preload yet), with "Always Use HTTPS" on.
6. Old `*.pages.dev` projects keep serving whatever they last built. Delete them (Workers & Pages → project → Settings → Delete), or point them at the site with a redirect rule.
7. The domain sends no email, so publish records that say so (each domain): TXT `@` `v=spf1 -all`, TXT `_dmarc` `v=DMARC1; p=reject; adkim=s; aspf=s`, and optionally a null MX (`MX @ 0 .`). If the domain later gets a mailbox, change SPF to the mail provider's value and add DKIM before relaxing anything.
8. Turn on 2FA for GitHub, Cloudflare and npm. Whoever can change the deployed JavaScript can read church data, so these accounts are the real security boundary.

## 2. Dropbox (default storage)

1. https://www.dropbox.com/developers/apps → Create app → **Scoped access** → **Full Dropbox** (shared folders are how treasurers share a church, and they are outside an app folder).
2. Permissions tab: `files.metadata.read`, `files.content.read`, `files.content.write` (Dropbox always adds `account_info.read`). Submit. Under OAuth 2, allow public clients (PKCE).
3. Settings tab → OAuth 2 redirect URIs: only `https://<your-site>/`. Don't add `http://localhost:5173/` to the production app (anyone could then run a lookalike locally under its name).
   - For local development there is a second app, **Fidelia Dev**: same access type and permissions, public clients allowed, and `http://localhost:5173/` as its only redirect URI. Its key goes in `.env.local`; the production key goes only in Cloudflare Pages. Shared folders belong to the Dropbox account, not the app, so the dev app can open the same test church files.
4. Set `VITE_DROPBOX_APP_KEY` (the App key; never the App secret, which the site doesn't use) in Cloudflare Pages and `.env.local`.
5. A new app is in development status: at most 500 Dropbox accounts (one per treasurer), across all churches. The app console shows the count under "Development users". Before a wide release, apply for **production** in the app console (free review; needs a working app and a privacy policy).

## 2b. Google (hidden unless `VITE_ENABLE_GOOGLE=1`)

Google Drive storage, the Drive picker and Gmail sending are hidden for now: the picker (needed for a second treasurer to reach a shared Drive file) fails in Safari, on iPhone and in Firefox because those browsers block its cookies. The setup below still applies if you turn it on.

1. Create a Google Cloud project. Enable the **Google Drive API** (and the **Gmail API** for Gmail sending).
2. OAuth consent screen: External. Scopes: `drive.file` (and `gmail.send` if used). `gmail.send` is a sensitive scope, so Google requires app verification before public use.
3. Credentials → OAuth client ID → **Web application**:
   - Authorized JavaScript origins: `https://<your-site>` and `http://localhost:5173`
   - Authorized redirect URIs: `https://<your-site>/`, `https://<your-site>/oauth-callback.html` (and the localhost equivalents)
4. Optional, so people can open a shared church file: Drive API → **Drive UI integration**, Open URL `https://<your-site>/`, default MIME type `application/octet-stream`, file extension `fidelia`.
5. Set `VITE_GOOGLE_CLIENT_ID` in Cloudflare Pages environment variables (and in `.env.local` for development).
6. Optional, recommended: **Choose in Google Drive** (Google Picker). Enable the **Google Picker API**. Under Credentials, create an **API key**: Application restrictions **None**, API restrictions **Google Picker API only**. Don't use a Websites (HTTP referrer) restriction: Google checks the key inside its own docs.google.com frame, where private windows and Firefox often send no referrer, and the picker then fails with "The API developer key is invalid". The key is public anyway (it ships in the page); limited to the Picker API it can only open Google's file chooser, which needs the user's own sign-in. Set `VITE_GOOGLE_API_KEY`. The key must be in the same project as the OAuth client. The app takes the project number from the start of the client ID, so no app ID setting is needed. Without them, people type a folder name instead and can't open church files shared with them.
   - The picker runs on its own page, `/drive-picker.html` (built only when `VITE_ENABLE_GOOGLE=1`), with its own CSP in `public/_headers`. Before turning Google on for real, move it to its own subdomain and switch Google sign-in from the implicit flow to authorization code + PKCE. That page loads Google's script and never holds church data. After deploying, check in the browser console that this page has the looser policy and that app pages still have the strict one.

## 3. Microsoft 365 sending (optional)

1. Entra admin center → App registrations → New. Supported accounts: any organization + personal.
2. Platform **Single-page application**, redirect URI `https://<your-site>/oauth-callback.html` (and localhost).
3. API permissions (delegated): `Mail.Send`, `offline_access`, `openid`, `profile`, `email`.
4. Set `VITE_MS_CLIENT_ID`.

These IDs are public identifiers, not secrets. They ship in the JavaScript bundle.

## 4. Before each release

- `npm test` and `npm run build` must pass. Changes to migrations, totals/reports or encryption need tests.
- A bad release can damage every church's file on its next save, and there is no server-side fix. Test with the demo and with a copy of a real church file on a preview deploy first.
- Schema changes: add a migration with `npm run db:generate`. Older app versions open newer files read-only and refuse to save.
