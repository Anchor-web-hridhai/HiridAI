# Deploying ANCHOR

ANCHOR is two pieces that are hosted separately:

| Piece | What it is | Where it can run |
|---|---|---|
| **Frontend** (`frontend/`) | Next.js app | **Vercel** or **Netlify** (or any Node host) |
| **Backend** (`backend/`) | FastAPI + SQLite, long-running | **Render, Railway, Fly.io, a VPS, or any Docker host** with a persistent disk |

> **The backend cannot run on Vercel or Netlify.** It keeps state in a SQLite file, holds an in-memory demo and
> runs as a normal long-lived server, none of which fit serverless functions. Host it first, then point the
> frontend at it.

## Read this first: there is no login

ANCHOR has no user authentication. **Do not expose the backend to the open internet unprotected.** Pick at least one:

- put the backend on a private network / VPN and only let your frontend host reach it,
- put an authenticating reverse proxy (basic auth, SSO, Cloudflare Access) in front of both pieces,
- turn on the platform's password protection for the frontend (Vercel Deployment Protection, Netlify password
  protection) **and** restrict the backend by IP or private networking.

## Step 1: deploy the backend

### Option A: Render (uses `render.yaml`)
1. Push the repo to GitHub, then in Render choose **New > Blueprint** and select it. It reads `render.yaml`.
2. Wait for the deploy and note the service URL, e.g. `https://anchor-api.onrender.com`.
3. In the service's **Environment** tab set `ANCHOR_CORS_ORIGINS` to your frontend's public URL (Step 2), then redeploy.
4. The blueprint attaches a 1 GB disk at `/app/data` so workspaces survive restarts (disks need a paid plan).

### Option B: any Docker host (Railway, Fly.io, a VPS)
```bash
cd backend
docker build -t anchor-api .
docker run -d --name anchor-api -p 8000:8000 \
  -v anchor-data:/app/data \
  -e ANCHOR_CORS_ORIGINS=https://YOUR-FRONTEND-URL \
  anchor-api
```
The `anchor-data` volume holds the database and the encryption key. **Keep it and back it up.**

### Option C: plain Python on a server
```bash
cd backend
python -m venv .venv && . .venv/bin/activate   # Windows: .\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8000
```

Backend environment variables (see `backend/.env.example`):

| Variable | Purpose |
|---|---|
| `ANCHOR_CORS_ORIGINS` | **Required when hosted.** Comma-separated frontend URLs allowed to call the API, e.g. `https://anchor.vercel.app` |
| `ANCHOR_SECRET_KEY` | Optional fixed encryption key (a Fernet key). If unset, a key file is created in `backend/data` |
| `ANCHOR_DB` | Optional path to the SQLite file (default `backend/data/anchor.db`) |
| `GEMINI_API_KEY` / `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | Optional live-AI key (it can also be pasted in the app) |

Check it works: open `https://YOUR-BACKEND-URL/api/health`. It should return `{"status":"ok", ...}`.

## Step 2: deploy the frontend

The only setting the frontend needs is the backend address, baked in at build time:

```
NEXT_PUBLIC_API_URL=https://YOUR-BACKEND-URL     (no trailing slash; must be https if the site is https)
```
Changing it requires a **redeploy**.

### Vercel
1. **Add New > Project**, import the repo.
2. Set **Root Directory** to `frontend`. Next.js is detected; leave the build settings at their defaults.
3. Add the environment variable `NEXT_PUBLIC_API_URL`, then **Deploy**.
4. Copy the production URL into the backend's `ANCHOR_CORS_ORIGINS` (add preview URLs too if you use them).

CLI alternative:
```bash
cd frontend
npx vercel env add NEXT_PUBLIC_API_URL production
npx vercel --prod
```

### Netlify
`netlify.toml` at the repo root already points Netlify at `frontend/` and enables its Next.js support.
1. **Add new site > Import an existing project**, pick the repo. Keep the build settings read from `netlify.toml`.
2. In **Site configuration > Environment variables** add `NEXT_PUBLIC_API_URL`, then deploy.
3. Copy the site URL into the backend's `ANCHOR_CORS_ORIGINS`.

CLI alternative:
```bash
npm i -g netlify-cli
netlify env:set NEXT_PUBLIC_API_URL https://YOUR-BACKEND-URL
netlify deploy --build --prod
```

## Step 3: connect them and smoke test

1. Backend `ANCHOR_CORS_ORIGINS` = the exact frontend URL (scheme + host, no path, no trailing slash).
2. Open the frontend. The landing page status box should say **live** with entity counts. "engine offline" means the
   frontend cannot reach the backend: check `NEXT_PUBLIC_API_URL`, CORS, and that both use `https`.
3. Open `/dashboard`, then `/onboarding` and create a workspace; restart the backend and confirm it is still there.

## Things that behave differently when hosted

- **"Scan this computer"** scans the machine running the backend and only accepts local requests, so it will not work
  through a hosted frontend. Use the **device agent** on real devices (Sources > Devices); each device needs a
  network path to the backend URL.
- **Connectors** (Microsoft 365, Google Workspace, GitHub) call out from the backend, so it needs outbound internet.
  They are read-only.
- **Demo data resets** whenever the backend restarts; your own workspaces are stored in the SQLite file.
- **Back up** `backend/data/anchor.db` and `backend/data/.anchor.key` together. Stored credentials cannot be
  decrypted without the key.
- Free tiers that sleep make the first request slow and cannot keep a disk.

## Local run, for comparison

```bash
cd backend && pip install -r requirements.txt && uvicorn main:app --port 8000
cd frontend && npm install && npm run build && npm run start -- --port 3000
```
