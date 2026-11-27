# ANCHOR — Connected Cybersecurity Intelligence ("AI That Protects")

ANCHOR maps the people, apps, devices, cloud resources and AI agents of **a company or an individual** into a live
permission graph, finds hidden access risks **deterministically**, simulates the blast radius of a permission
**before** it is approved, shows how an attacker would actually get in, and explains it all in plain English
through an evidence-grounded AI assistant.

It runs in two modes, side by side:

| | Demo workspace | Your workspaces |
|---|---|---|
| Data | Simulated organisation, **Meridian Labs** (in memory, instant **Reset Demo**) | Your own people, devices, apps and permissions, saved in SQLite on this machine |
| Sources | none (simulated) | live connectors, CSV/JSON import, device agent, "scan this computer", manual entry |
| Actions | revoke / tighten / approve on the in-memory graph | the same, plus offboard people and quarantine devices, with a persistent audit trail |

## Run it (2 commands, 2 terminals)

**Prerequisites:** Python 3.11+ and Node.js 20+.

**Terminal 1 — backend (FastAPI, port 8000)**

```powershell
cd backend; python -m venv .venv; .\.venv\Scripts\python.exe -m pip install -r requirements.txt; .\.venv\Scripts\python.exe -m uvicorn main:app --port 8000
```

**Terminal 2 — frontend (Next.js, port 3000)**

```powershell
cd frontend; npm install; npm run dev -- --port 3000
```

Open <http://localhost:3000>, press **Launch Live Intelligence Console**, or go to **/onboarding** to set up your own
workspace. (macOS/Linux: `source .venv/bin/activate && pip install -r requirements.txt && uvicorn main:app --port 8000`.
After the first run only `uvicorn ...` and `npm run dev` are needed.)

## The landing page (`/`)

A full tour of every feature, built with Motion (motion.dev): a hero with a live engine status, then eleven chapters
(trust map, free view, detectors, what-if lab, breach simulation, act, people & devices, connectors, onboarding for
companies and individuals, AI analysis, security) and a closing call to action. Scroll from chapter to chapter and
each scene **plays by itself** when it comes into view, holds its last frame for 2 seconds, dissolves and loops; there
is nothing to scrub. A chapter rail and progress line track where you are. On small screens, short windows and with
`prefers-reduced-motion` the scenes become normal stacked sections showing their final state and nothing autoplays.
Each chapter lives in `frontend/src/components/landing/` on a shared kit (`kit.tsx`: `Pinned` autoplay stage, eased
`useSeg` beats, `Reveal`, `ProductFrame`, `MiniCard`). The illustrations use the Meridian Labs demo's real facts; the
setup walkthrough numbers are examples. For the smoothest playback run the production build
(`npm run build` then `npm run start -- --port 3000`); the dev server is noticeably slower.

## Getting started with your own data

The guided setup (`/onboarding`, also reachable from the workspace menu → *new workspace*) walks through:

1. **Who is this for:** a company, or just you.
2. **Name it.**
3. **Bring your data in** (any mix, add more later on **/sources**):
   - **Live connectors** (read-only): Microsoft 365 (Entra ID + Intune), Google Workspace, GitHub.
   - **CSV / JSON import** for people, devices, apps, data assets and permissions, with templates, a row-by-row
     validation preview and column-name aliases (`email`, `mail`, `upn` all work). Nothing changes until you press import.
   - **Device agent** (`backend/agent/anchor_agent.py`): one dependency-free Python file that reports disk encryption,
     firewall, antivirus, patch age and exposed remote-access services. Create an enrolment token, run the one-line
     command on a device. Use `--print` to see exactly what would be sent.
   - **Scan this computer**: the same checks run on the machine hosting ANCHOR (loopback requests only).
   - **Individuals:** quick-add presets for the accounts that matter (email, banking, cloud storage...) and other devices.
4. **What matters most:** tag your crown jewels (critical / high / medium / low). Risk is relative to what is at stake.
5. **AI analysis (optional):** paste a Gemini, Anthropic or OpenAI key. It is verified with one real request, stored
   **encrypted**, and never shown again. With a key, the assistant and the security brief are written by a live model
   from ANCHOR's evidence; without one, the built-in Local Evidence Engine answers offline.
6. **First analysis:** a security brief and your score, then the map.

### Day to day

| Page | What it is for |
|---|---|
| **map** (`/dashboard`) | Trust Map, inspector, What-If Lab, breach simulation, Action Centre, AI assistant |
| **people** | everyone with MFA, last sign-in, devices, how much sensitive data they reach; add a person with initial access, **offboard** with a preview of everything that will be revoked |
| **devices** | every endpoint with encryption / firewall / protection / patching / last seen; **quarantine** a device; enrol more |
| **sources** | connectors (sync now / disconnect), imports, device enrolment, AI key, workspace rename / delete |

New detectors for real estates (alongside Permission Afterlife, Purpose Drift and AI Agent Guardian):

- **Device posture:** unencrypted disk, exposed RDP/SMB/VNC/Telnet, firewall or antivirus off, stale patches, MDM
  non-compliance, devices that stopped reporting but still hold access, unmanaged devices that reach sensitive data.
  Severity rises with what the device's owner can reach, and **unknown values are never counted as bad**.
- **Identity hygiene:** no MFA (critical on admins), dormant accounts, external identities reaching sensitive data,
  apps nobody owns.

Findings that ANCHOR cannot change itself (turn on BitLocker, enforce MFA) carry **how-to-fix steps** and clear on
their own at the next agent check-in or source sync. Provider data syncs with a **baseline**: the first sync is the
approved scope, later growth appears as Purpose Drift, and **Approve** records a deliberate change as the new baseline.

## The map: structured and free view

The Trust Map is a custom SVG renderer. Cards carry vector icons; connections are curves with data dots flowing in the
direction of access, and risky ones are tagged on the line. Click a card for an action bar: fix, blast radius, breach
from here, grant access, ask ai.

- **structured:** three lanes (identities, apps + agents, data) with ordering tuned to minimise crossings.
- **free:** a physics view. Cards float under link springs, repulsion and collision. **Drag any card**: connected cards
  follow, and the card stays pinned where you drop it. Double-click to unpin; *arrange* re-organises everything;
  *pin all / unpin all*. Layouts persist per workspace. Respects `prefers-reduced-motion`.

## Breach simulation (What-If Lab → "simulate a breach")

Pick an attacker scenario (stolen device token, compromised vendor app, prompt-injected AI agent, phished employee,
offboarded contractor) or **any entry point in any workspace**. ANCHOR computes everything the attacker can reach, the
hop-by-hop chain to the most sensitive data, why each hop works (drifted scope, offboarded identity, unmanaged device,
inherited access, agent boundary breach), and which single fix cuts the most access. Play it on the map; apply the fix
and the breach is re-simulated.

**Hosting it?** See [DEPLOY.md](DEPLOY.md): frontend on Vercel or Netlify, backend on Render or any Docker host.

## Optional: live LLM explanations without the UI

Besides the onboarding/sources form, a key can come from `backend/.env` (copy `.env.example`): `GEMINI_API_KEY`,
`ANTHROPIC_API_KEY` or `OPENAI_API_KEY`. A key saved in the UI takes priority. If a call fails the assistant silently
falls back to the local engine. The model only ever receives Layer 1 evidence for the workspace you are viewing
(findings, entity names and emails, permission scopes, paths); connector secrets and tokens are never included.

## Security model: read this before using real data

- **Read-only toward providers.** Connectors only issue GET requests (plus the OAuth token exchange). ANCHOR cannot
  revoke anything at Microsoft, Google or GitHub: *revoke / offboard / quarantine change ANCHOR's map and audit trail*,
  and you still apply the same change at the provider. The confirm dialogs say so.
- **Secrets are encrypted at rest** (Fernet) with a key kept outside the database: `ANCHOR_SECRET_KEY`, or a key file
  at `backend/data/.anchor.key`. Secrets are never returned by the API, logged, or shown again (only `••••1234`).
  Enrolment tokens are stored as SHA-256 hashes and shown once.
- **There is no user login.** ANCHOR assumes it runs on your own machine (it binds to localhost). **Do not expose
  port 8000 or 3000 to a network** until authentication is added. Device agents on other machines need to reach the
  server, so for a real fleet put it behind your VPN / an authenticating reverse proxy.
- **The agent minimises data:** it sends posture booleans, OS version, patch age and *only* the remote-access ports
  (23/445/3389/5900), not the list of listening ports, files, browsing data or installed software. The server also
  whitelists and clamps every field it receives.
- `backend/data/anchor.db` and `.anchor.key` hold your data: back them up, and keep them out of version control
  (`.gitignore` covers them).

## Using the console

- **Command palette (`Ctrl/⌘+K` or `/`):** jump to any entity or finding, run a scenario, switch panels, fit/export the
  map, ask the AI.
- **Confirm with impact:** *Revoke*, *Tighten* and *Approve* first show exactly what changes and the projected score
  (`POST /api/actions/preview`), then apply on confirmation.
- **Shortcuts:** `1`–`4` switch panels, `]` hides the panel, `Esc` clears a selection / trace / simulation, `?` lists all.

## The 3-minute demo script (Meridian Labs)

1. **`/`** → *Launch Live Intelligence Console*.
2. **Permission Passport:** click the amber edge *QuickNotes Sync → Shared Operations Drive* (approved for
   `read:calendar`, now holds `read:drive_all` and `export:files`). Click **Maya Lin** (inactive, still has access).
3. **What-If Lab:** *Let MeetingBot AI read the Shared Drive* lights a crimson chain to the Finance Vault and PII
   database (70 → 82, `HIGH_RISK_BLOCK`); *DesignFlow Studio read Brand Assets* is `LOW_RISK_SAFE`.
4. **Ask AI to Explain This Simulation:** evidence-cited answer; click a cited entity to highlight it.
5. **Breach simulation:** *Stolen personal iPad* → iPad → QuickNotes → Shared Drive → Finance Vault; apply the top
   fix and the breach is contained.
6. **Action Centre:** *Revoke Access* on Maya Lin: 70 → 55. **Reset Demo** to replay.
7. Try the **free** layout toggle on the map and drag a card.

## Architecture

```
backend/
  main.py                  FastAPI app; every analysis endpoint takes ?ws=<workspace id> (default: the demo)
  data/meridian_labs.json  demo dataset (19 nodes, 25 permissions) + grant and breach scenarios
  data/anchor.db           SQLite (created on first run): workspaces, graph, audit, connectors, enrolments, AI key
  engine/
    graph_engine.py        NetworkX DiGraph store (demo = in memory, workspaces = write-through to SQLite)
    rules.py               detectors: afterlife, drift, AI agent, device posture, identity hygiene + risk score
    simulator.py           What-If Lab on a deep copy, never the live graph
    attack.py              breach simulation: reach, kill-chain steps, abuse classification, choke points
    ingest.py              normalisation + merge with baselines (drift), pruning per source
    importers.py           CSV/JSON importers, templates, column aliases
    devices.py             agent report sanitising and device -> graph mapping
    directory.py           people/device views; add, offboard, quarantine, edit, remove
    connectors/            Microsoft 365, Google Workspace, GitHub (read-only REST connectors)
    ai_config.py, secrets.py   encrypted AI key + credential vault
    ai_assistant.py        evidence-only prompt, Gemini/Anthropic/OpenAI, offline fallback
    db.py, workspaces.py   persistence and the workspace registry
  agent/anchor_agent.py    standalone device agent
  test_engine.py, test_workspaces.py, test_connectors.py   137 tests
frontend/                  Next.js (App Router) + TypeScript + Tailwind
  src/app/                 / (scrolling landing), /onboarding, /dashboard, /people, /devices, /sources
  src/components/landing/  the landing chapters + kit.tsx (Pinned autoplay stage, Reveal, ProductFrame, MiniCard)
  src/components/TrustMap.tsx + lib/freeLayout.ts, useFreeLayout.ts   SVG map, lanes + physics view
  Motion (motion.dev) and anime.js for animation; all of it respects prefers-reduced-motion
```

**API (selection):** `GET /api/graph|findings|audit|people|devices|setup` · `POST /api/simulate|attack/simulate|
actions/preview|actions/remediate|assistant/query|analysis/brief` · workspaces `GET|POST /api/workspaces`,
`PATCH|DELETE /api/workspaces/{id}` · `POST /api/import/preview|commit` · `POST /api/entities`,
`PATCH|DELETE /api/entities/{id}`, `POST /api/permissions` · `POST /api/people/{id}/offboard[/preview]`,
`POST /api/devices/{id}/quarantine[/preview]` · `POST /api/devices/scan-local` · agent `POST /api/agent/enrollments`,
`POST /api/agent/checkin` (token auth), `GET /api/agent/download` · connectors `GET /api/connectors/catalog`,
`GET|POST /api/connectors`, `POST /api/connectors/{id}/sync`, `DELETE /api/connectors/{id}` · AI
`GET|PUT|DELETE /api/settings/ai`. Interactive docs at <http://localhost:8000/docs>.

**Risk score (0–100):** finding weights (critical 15, high 8, medium 4, low 1) plus a capped "hidden reach" term for
third-party apps and AI agents that reach sensitive resources through two or more hops. Device and identity findings
feed the score with a cap, so a large estate does not saturate it. An edge whose whole scope is metadata-only (e.g.
`read:calendar`) opens no data path, which is why *Tighten to Intended Scope* genuinely shrinks a blast radius.

## Verify

```powershell
cd backend; .\.venv\Scripts\python.exe -m pytest -q          # 137 tests
cd frontend; npm run lint; npx tsc --noEmit; npm run build   # frontend gates
```

## Known limits (honest list)

- **Connectors are not yet verified against live tenants.** They are written to the providers' documented REST APIs
  and unit-tested against realistic fixtures (including pagination, 403/401 handling, secret scrubbing), and the
  GitHub error path was exercised against the real API with an invalid token. Use **test connection** first; optional
  endpoints (Intune, sign-in activity, MFA reports) degrade to warnings with a clear reason. Several need premium
  licences (Entra ID P1) or owner-level tokens; the connector tells you what was unavailable.
- **The agent is verified on Windows.** The macOS and Linux collectors are best-effort and report "unknown" rather than guess.
- **No authentication / multi-user / RBAC yet** (see the security model above), and sync is manual ("sync now"), not scheduled.
- Okta, AWS IAM and other providers are not built yet; the CSV importers cover anything that can export a list.
- AI agents are recognised from imports/manual entry (`ai_agent`); connector apps are treated as apps.
- The free-view physics keeps cards from overlapping, but arrows can still pass under unrelated cards: drag to tidy.
- `npm run build` downloads Google Fonts, so it needs an internet connection.
