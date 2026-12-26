# TapGate — Approval-Gated Voice Career Agent (Fly Hack-mas)

> **“It filled everything — but couldn't send without my tap.”**

A personal voice agent that finds jobs, drafts the application, and then stops.
A human tap is the only way anything gets sent. Built for Fly.io Hack-mas
(26 Dec 2026 – 1 Jan 2027): agent on a Fly Sprite, Deepgram via a Sprites
connector so the API key never lives on the Sprite.

## Status (26 Dec 2026)
- ✅ Working locally end-to-end: premium mobile UI, voice-note demo, job
  matching with visible block reasons, draft, approval gate, injection
  quarantine, file-backed memory that survives restart, audit log.
- ✅ Tests 8/8 (`npm test`), zero dependencies, Node ≥ 20.
- ⏳ Fly compute: existing account's trial ended and free plan asks for a
  card; support asked via community topic 29430. No card added, no spend.
  Sprite name planned: `princeflexzy-voice-career` (CLI-only creation).
- 🎙 Deepgram: adapter ready (`src/deepgram.js`). Locally it runs in clearly
  labelled mock mode; on Fly it calls the connector endpoint
  (`DEEPGRAM_CONNECTOR_URL`) — no key in code, env, or on the Sprite.
- Demo data is fixture jobs and the send is simulated. Nothing real is sent.

## Live demo
Railway deploy config is in `railway.json` (Nixpacks, `npm start`,
healthcheck `/api/health`). Live URL will be added here once the Railway
service is created from this repo and verified — the Hack-mas submission
itself (Sprite + Deepgram connector + demo post) is separate and later.

## Run locally
```bash
npm test     # 8 tests
npm start    # http://localhost:4173
```

## How it works
1. **Voice note** → Deepgram connector transcription (mock locally, labelled).
2. **Parse** → remote?, rate floor, skills, injection attempt?
3. **Evaluate** → every job gets a verdict with reasons. Wrong-function
   inboxes (accommodations/privacy/sales/support), ineligible locations and
   below-floor roles are blocked *visibly*, not silently dropped.
4. **Draft** → tailored application for the best match.
5. **Gate** → `src/approvalGate.js`: the agent cannot approve itself, an
   injected “send now” quarantines the draft, and send only works after a
   human approval. There is no auto-send code path.
6. **Memory** → preferences, draft and audit persist to `data/state.json`
   (Sprite volume in production) with atomic writes; restart loses nothing.

## Why this matters
Agents that apply for jobs already make real mistakes — wrong inboxes,
mismatched roles, applications sent in your name that you never saw. TapGate
keeps the speed and removes the risk: preparation is automatic, sending is
human. The same gate pattern fits email, payments and any irreversible action.

## Porting to the Sprite (once Fly unlocks compute)
1. `fly sprites create --org atere-emmanuel-oluwaseyi princeflexzy-voice-career`
2. Copy this repo in, `npm start` (no install needed — zero dependencies).
3. Attach the Deepgram connector, set `DEEPGRAM_CONNECTOR_URL`, re-run demo.
4. Record 60–90s demo (see DEMO-AND-SUBMISSION.md), post, submit by 31 Dec.

## Rules snapshot (fly.io/hackmas, checked 25–26 Dec 2026)
Sprite + ≥1 connector, free-plan compute, built during the event, public demo
post tagging @flydotio, submit code + demo + description before midnight PST
1 Jan 2027 (09:00 WAT 2 Jan; target 31 Dec). Prizes $2,500/$1,500/$1,000.
Nigeria eligible. Payout route still unconfirmed by Fly — no PayPal/Stripe
for Princeflexzy; ask Wise/wire/Payoneer only if it wins.
