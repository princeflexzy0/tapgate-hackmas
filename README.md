# GENESIS — Describe it. It lives. (Fly Hack-mas)

> **No app store. No code. No waiting.** Say what you need; GENESIS instantly
> creates a beautiful private micro-app — real data, real actions, memory that
> survives restart — then evolves it as you talk.

Built for Fly.io Hack-mas (26 Dec 2026 – 1 Jan 2027): a personal agent on a
Fly Sprite with partner connectors. Everyone on Earth needs software that
does not exist for them — a CRM for one freelancer, a planner for one wedding,
a counter for one habit. GENESIS makes that software in seconds, privately.

## What it does
1. **Describe** by voice (Deepgram connector; browser speech in demo) or text.
2. **Generate** — the agent parses intent into a living app spec: kind
   (CRM / planner / counter / tracker), fields, stages, seed records, metrics.
3. **Use it immediately** — add entries, tick tasks, advance deal stages,
   increment counters; metrics recompute live.
4. **Edit everything / evolve by talking** — inline record editing (every
   field), add/remove/rename fields and stages, rename, retheme, search,
   duplicate, reminders, metrics, **version history with undo**.
5. **Approval-locked agent actions** — "draft a follow-up" creates a locked
   draft; approve/reject is yours. Approving in this demo marks intent only:
   nothing is sent or published.
6. **Sign in (WorkOS)** — private library per user, guest library separate.
   Demo sign-in is labelled mock and never asks for a password; production
   is WorkOS SSO/magic-link via connector.
7. **Cross-app memory + pricing/waitlist** — people/organisations/categories
   remembered across apps; Free/$15/$30/$99 plans with waitlist.
8. **Trust pages** — privacy, terms, security, cookies, refunds, contact,
   about, pricing, with full footer.
9. **Remember** — apps persist on the Sprite volume (`data/state.json`,
   atomic writes); restart loses nothing. Library of all your living apps.

## Privacy & connectors (honestly labelled)
- Deepgram = voice, Pinecone = memory of similar apps, Box = spec archive,
  WorkOS = owner verification — via Sprites connectors, so keys never live
  on the Sprite, in this repo, or in env.
- Unconfigured connectors run in **explicit labelled mock mode**
  (`src/deepgram.js`, `src/connectors.js`) — never passed off as real.
- Nothing is published, shared or sent. "Deploy" is a private slug concept
  with sharing locked. No private data leaves the Sprite in this demo.

## Run
```bash
npm test     # genesis + legacy gate tests
npm start    # http://localhost:4173  (light premium mobile UI)
```
Zero dependencies, Node >= 20. Railway: `railway.json` (Nixpacks, `npm start`,
healthcheck `/api/health`) — create a Railway service from this repo, generate
a domain, verify health/home/phone flow before sharing the URL.

## Sprite port (once Fly unlocks free compute)
1. `fly sprites create --org atere-emmanuel-oluwaseyi princeflexzy-voice-career`
2. Copy repo in, `npm start`. Attach Deepgram/Pinecone/Box/WorkOS connectors,
   set `*_CONNECTOR_URL` endpoints, re-run the demo.
3. Record 60–90s demo: describe → app appears → use it → evolve → restart →
   it remembers. Post tagging @flydotio, submit by 31 Dec 2026
   (deadline 09:00 WAT 2 Jan 2027).

## Status (26 Dec 2026)
- Working locally end-to-end; tests green; GitHub repo
  `princeflexzy0/tapgate-hackmas` (GENESIS pivot, same repo).
- Fly compute pending: existing account trial ended, free plan asks for a
  card; community support topic 29430 awaiting reply. No card, no spend.
- Railway live: https://tapgate-hackmas-production.up.railway.app (GENESIS project).

## Publish, custom domains, export
- Every app gets a slug and public URL: `<base>/a/<slug>` (copy it in the
  Publish panel). Private until the owner publishes; then a sanitised
  read-only page serves title/fields/metrics/records — never prompt,
  history, reminders or account data. Unpublish returns it to private (404).
- Custom domain: enter e.g. `app.yourbusiness.com` in the Publish panel.
  GENESIS returns exact DNS records (CNAME for subdomains, A/ALIAS for apex,
  TXT `_genesis-verify` ownership token) pointing at
  `GENESIS_CUSTOM_DOMAIN_TARGET` (default: the Railway host). Add them at
  your registrar, tap Verify — status goes pending → verified/misconfigured.
  Once verified + published, the domain serves the app at `/` while the app
  and data stay on GENESIS servers (TLS via the hosting platform).
- Export any app: JSON (`genesis-app/v1`), standalone HTML, or ZIP
  (`index.html` + `app.json` + `README.md`) — sanitised, no credentials.

## API keys (env names only — values in secret store, never repo/chat)
See `.env.example`. Routing: connector URL → direct API → labelled
deterministic fallback. `GET /api/config/status` shows configured booleans,
payment test/live mode labels (from key prefix only), the env-name setup
guide and a readiness summary — never values. The workspace **Providers**
panel renders the same data, and `POST /api/providers/test` runs a safe
configuration test: presence checks plus Stripe/Paystack checkout dry-runs
(`previewCheckout`) with no provider contact and no charge created.
- LLM: `OPENAI_API_KEY` | `GEMINI_API_KEY`/`GOOGLE_API_KEY` | `ANTHROPIC_API_KEY`,
  `GENESIS_LLM_PROVIDER`, `GENESIS_LLM_MODEL`
- Voice: `DEEPGRAM_API_KEY` · Memory: `PINECONE_API_KEY` (index auto-discovered; `PINECONE_HOST`/`PINECONE_INDEX` optional)
- Archive: `BOX_CLIENT_ID` + `BOX_CLIENT_SECRET` + `BOX_ENTERPRISE_ID` (or `BOX_ACCESS_TOKEN`) · Identity: `WORKOS_API_KEY` + `WORKOS_CLIENT_ID`
- URLs: `GENESIS_PUBLIC_BASE_URL`, `GENESIS_CUSTOM_DOMAIN_TARGET`
- Sprites connectors: set the matching `*_CONNECTOR_URL` instead of a key.

## Routes
`/` landing · `/app` workspace · `/a/<slug>` published app ·
`/pricing.html` + privacy/terms/security/cookies/refunds/about/contact.
Hack-mas deadline: 09:00 WAT 2 Jan 2027 (submit by 31 Dec).

## Multi-page sites, visual editor, voice, payments (26 Dec rebuild)
- Every creation also generates a full multi-page website (home/shop/product/
  pricing/login/privacy/contact for ecommerce) served at `/a/<slug>/<page>`
  once published, with connected nav, cart and checkout.
- No-code visual editor in the workspace: brand/phone, theme colours, pages,
  sections (heading/text/button/image picker, URL or upload), products/prices.
- Voice: live interim+final transcript in the composer; audio is recorded and
  sent to `POST /api/voice/transcribe` (Deepgram when `DEEPGRAM_API_KEY` is
  set, labelled browser fallback otherwise).
- Payments: sellers connect Paystack subaccount (NGN/Africa) or Stripe Connect
  account (global) in the workspace; `POST /api/checkout` creates checkout with
  GENESIS commission (`GENESIS_COMMISSION_BPS`) taken automatically —
  Paystack `transaction_charge` / Stripe application fee. Platform keys
  (`PAYSTACK_SECRET_KEY`, `STRIPE_SECRET_KEY`) are set by the operator in the
  deployment secret store; until then checkout returns labelled
  `setup_required`. Customer money goes to the seller, never GENESIS custody.
  Test/live mode is labelled everywhere payments appear (workspace panel,
  payment cards, checkout responses): `sk_test_` = “Test mode — no real
  money moves”, `sk_live_` = live; unrecognised prefixes are labelled
  unknown rather than guessed.
