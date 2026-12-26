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
