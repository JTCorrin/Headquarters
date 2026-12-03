# Headquarters

Open-source, self-hosted CRM with a built-in AI Assistant — licensed under the [MIT License](LICENSE).

Manage contacts, leads, clients, products, quotes, invoices, recurring invoices, bills, client payments, projects, tasks, notes, meetings, email, campaigns, and playbooks across multiple organisations with full row-level security.

## Highlights

- **Built-in AI Assistant** — Chat with your CRM using your own provider (OpenAI, Anthropic, Google Gemini, OpenRouter, or any OpenAI-compatible endpoint). Tool actions respect each user's role, require inline approval for sensitive writes, and keep conversations private per member.
- **Agent Email (optional)** — Give your organisation's assistant its own SMTP/IMAP address under **Organisation → Integrations** so users can ask it to email colleagues or themselves, and optionally let it react to incoming emails from organisation members.
- **Quotes, Invoices, Bills & Accountant Workflow** — Full quote → invoice → payment lifecycle, recurring invoice schedules, optional automatic BCC/separate invoice copies to your accountant, and a restricted `billing` (Accountant) role with private AI Assistant access.
- **Email, Calendar, Campaigns & Playbooks** — Connect personal IMAP/SMTP (or Gmail / Microsoft 365 OAuth) mailboxes, Google Calendar / CalDAV sync, campaign queues, and automated playbooks.
- **100% Self-Hosted, No Paywalls** — Unlimited organisations, unlimited seats, no Stripe SaaS billing or license keys.

## Architecture

```text
Browser
  │
  ▼ HTTPS (Reverse proxy: Caddy / Nginx / Traefik)
  ├──► Headquarters (SvelteKit Node server / Docker, port 3000)
  │      ├── Same-origin proxy `/api/v1/*` ──► Supabase Edge Function `api-v1`
  │      ├── AI Assistant `/api/assistant/chat` ──► Configured LLM provider + `api-v1` MCP
  │      └── Health probe `/api/health`
  │
  └──► Supabase Kong API Gateway (port 8000 / 54321 locally)
         ├── GoTrue Auth (`/auth/v1`)
         ├── Storage (`/storage/v1`, signed URLs for org assets & documents)
         ├── Edge Runtime (Deno: `api-v1`, `mailbox-sync`, `jobs-recurring-invoices`, `jobs-campaigns`, `jobs-playbooks`)
         └── PostgreSQL 17 (RLS, Vault, `pg_cron`, `pg_net`)
```

**Tech stack:** SvelteKit 2 + Svelte 5 + Tailwind CSS 4 (`@sveltejs/adapter-node`), Supabase (Postgres 17, Auth, Storage, Deno Edge Functions), pgTAP, Vitest, Playwright.

---

## Quick Start (Local Development)

### Prerequisites

- [Docker](https://docs.docker.com/get-docker/) with the daemon running
- [Node.js](https://nodejs.org/) 22+
- [pnpm](https://pnpm.io/) 10 — pinned via `packageManager` in `package.json`; run `corepack enable` once
- [Supabase CLI](https://supabase.com/docs/guides/cli/getting-started) 2.111+
- Optional: [Deno](https://deno.com/) 2.x (only for linting/testing Edge Functions locally)

### Start the stack

```sh
git clone https://github.com/JTCorrin/Headquarters.git
cd Headquarters
corepack enable
./scripts/dev-up.sh
```

`dev-up.sh` is idempotent and will:

1. Run `pnpm install` if `node_modules` is missing.
2. Start the local Supabase Docker stack (`supabase start`) and run migrations + seed on the first run.
3. Create `.env` from [`.env.example`](.env.example), fill in `PUBLIC_SUPABASE_URL` / `PUBLIC_SUPABASE_ANON_KEY`, and generate a matching `ASSISTANT_INTERNAL_SECRET` in both `.env` and `supabase/functions/.env`.
4. Serve all Edge Functions (`supabase functions serve`, logs in `.local/api-v1.log`).
5. Start SvelteKit at `http://127.0.0.1:5173`.

Open [http://127.0.0.1:5173](http://127.0.0.1:5173) and sign up. Local Auth requires email confirmation: open Mailpit at [http://127.0.0.1:54324](http://127.0.0.1:54324), confirm your address, and create your first organisation in onboarding.

### Useful dev commands

```sh
pnpm dev:stack                  # same as ./scripts/dev-up.sh
pnpm dev:stack:reset            # wipe local DB (migrations + seed), then start
./scripts/dev-up.sh --no-app    # backend only; run `pnpm dev --host 127.0.0.1` yourself
./scripts/dev-status.sh         # print URLs and truncated anon key
./scripts/dev-down.sh           # stop functions serve + `supabase stop` (keeps DB volumes)
```

| Local Service       | URL                    |
| ------------------- | ---------------------- |
| Headquarters App    | http://127.0.0.1:5173  |
| Supabase API (Kong) | http://127.0.0.1:54321 |
| Supabase Studio     | http://127.0.0.1:54323 |
| Mailpit (dev inbox) | http://127.0.0.1:54324 |
| Postgres            | 127.0.0.1:54322        |

---

## Self-Hosting Guide (Production)

Headquarters runs as a standard Node.js / Docker web server in front of either a **self-hosted Supabase** stack (Docker Compose) or a **managed Supabase** project.

### Recommended Server Sizing

| Deployment                                                | Recommended Spec                                | Notes                                                                                                    |
| --------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **App + Self-Hosted Supabase (recommended)**              | **4 vCPU, 8 GB RAM, 80 GB SSD**                 | Comfortably fits Postgres 17, full Supabase stack, cron workers, and up to ~20–30 active users.          |
| **App + Trimmed Self-Hosted Supabase (solo / tiny team)** | **2 vCPU, 4 GB RAM, 50 GB SSD** (+ 2–4 GB swap) | Disable unused Supabase containers (`analytics`/Logflare, `vector`, `realtime`) to save ~1.5–2.5 GB RAM. |
| **App only (with managed Supabase)**                      | **1–2 vCPU, 2 GB RAM, 20 GB SSD**               | The SvelteKit runtime itself uses ~150–300 MB RAM.                                                       |

### Understanding the URLs

Self-hosted Supabase setups expose three distinct endpoints — mapping them correctly avoids login redirect loops and broken Storage links:

| Variable                                                                                      | What it points to                                                                                                                                                                                          | Public?                                                    |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Supabase Auth **`SITE_URL`** _(+ `ADDITIONAL_REDIRECT_URLS` including `<app>/auth/callback`)_ | **Headquarters app** (e.g. `https://crm.example.com`). Set `ORIGIN`, `API_CORS_ORIGIN`, and `APP_BASE_URL` to this same origin.                                                                            | **Yes**                                                    |
| Supabase **`API_EXTERNAL_URL`** / **`SUPABASE_PUBLIC_URL`**                                   | **Supabase Kong API gateway** (typically port `8000` behind your reverse proxy, e.g. `https://supabase.example.com`). Set Headquarters' `PUBLIC_SUPABASE_URL` and Edge's `STORAGE_PUBLIC_URL` to this URL. | **Yes** (browser calls `/auth/v1` and signed Storage URLs) |
| **Supabase Studio**                                                                           | Admin dashboard (internal port `3000`). Headquarters never connects to Studio.                                                                                                                             | **No** — keep behind VPN, Tailscale, LAN, or basic auth    |

### Step 1: Set up Supabase & apply migrations

- **Self-hosted Supabase:** Use the [official Supabase self-hosting Docker Compose](https://supabase.com/docs/guides/self-hosting/docker) with **Postgres 17** (with `pg_cron`, `pg_net`, and Vault enabled). Headquarters does **not** use `realtime`, `analytics` (Logflare), or `vector`, so you may disable those services to reduce memory usage.
  - Set `SITE_URL=https://crm.example.com` and add `https://crm.example.com/auth/callback` to `ADDITIONAL_REDIRECT_URLS`.
  - Apply all SQL files in [`supabase/migrations/`](supabase/migrations/) in filename order (or use `supabase db push --db-url "postgresql://..."`).
- **Managed Supabase:**
  ```sh
  supabase login
  supabase link --project-ref <project-ref>
  supabase db push
  ```
  In the Supabase dashboard, set Auth **Site URL** to `https://crm.example.com`, add `https://crm.example.com/auth/callback` to Redirect URLs, and optionally copy the branded email templates from [`supabase/templates/`](supabase/templates/).

> [!CAUTION]
> Never run `supabase db reset` against a production database, and do not run `supabase config push` with the committed `supabase/config.toml` (it contains local `127.0.0.1` development defaults).

### Step 2: Deploy Edge Functions & secrets

Headquarters uses five Deno Edge Functions under [`supabase/functions/`](supabase/functions/):

- `api-v1` — Main CRM REST & MCP API router (`verify_jwt = false` in `config.toml`; validates user JWTs and API keys internally)
- `mailbox-sync` — Polls personal IMAP mailboxes and org Agent Email inboxes
- `jobs-recurring-invoices` — Generates due recurring invoices
- `jobs-campaigns` — Sends queued campaign batches
- `jobs-playbooks` — Evaluates playbook triggers and actions

Set these Edge Function secrets (via `edge-runtime` container env on self-hosted Docker, or `supabase secrets set --env-file ./supabase/functions/.env.production` on Supabase Cloud):

```dotenv
API_CORS_ORIGIN=https://crm.example.com
APP_BASE_URL=https://crm.example.com
STORAGE_PUBLIC_URL=https://supabase.example.com
ASSISTANT_INTERNAL_SECRET=<openssl rand -hex 32>

# Cron worker shared secrets (each generated with `openssl rand -hex 32`)
MAILBOX_SYNC_SECRET=<secret>
RECURRING_INVOICES_CRON_SECRET=<secret>
CAMPAIGNS_CRON_SECRET=<secret>
PLAYBOOKS_CRON_SECRET=<secret>
```

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically by Supabase — never expose `SUPABASE_SERVICE_ROLE_KEY` to the browser or SvelteKit app env. Never enable `*_STAGING_STUB` or `AI_COMPLETION_STUB` in production.

### Step 3: Schedule background jobs

All four cron workers authenticate with a shared-secret header:

| Function                  | Cadence           | Auth Header                        |
| ------------------------- | ----------------- | ---------------------------------- |
| `mailbox-sync`            | Every 1 minute    | `x-mailbox-sync-secret`            |
| `jobs-campaigns`          | Every 1 minute    | `x-campaigns-cron-secret`          |
| `jobs-recurring-invoices` | Every 5 minutes   | `x-recurring-invoices-cron-secret` |
| `jobs-playbooks`          | Every 1–5 minutes | `x-playbooks-cron-secret`          |

You can trigger them either via **Postgres `pg_cron` + `pg_net`** (create a Vault secret named `project_url` holding your Kong URL; `mailbox-sync` and `jobs-recurring-invoices` migrations schedule themselves automatically, and `scripts/configure-campaign-scheduler.mjs` configures `jobs-campaigns`) or via **host `cron` / systemd timers**:

```sh
# Example host cron call (keep secrets in 0600 files, not inline in crontab)
curl -fsS -X POST https://supabase.example.com/functions/v1/mailbox-sync \
  -H "x-mailbox-sync-secret: $MAILBOX_SYNC_SECRET"
```

### Step 4: Run the Headquarters app

#### Option A: Docker (recommended)

Build the included multi-stage [`Dockerfile`](Dockerfile) (ships with `BODY_SIZE_LIMIT=10M` and a built-in `/api/health` healthcheck):

```sh
docker build -t headquarters:latest .

docker run -d \
  --name headquarters \
  --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  -e ORIGIN=https://crm.example.com \
  -e PUBLIC_SUPABASE_URL=https://supabase.example.com \
  -e PUBLIC_SUPABASE_ANON_KEY=<your-anon-key> \
  -e ASSISTANT_INTERNAL_SECRET=<same-secret-as-edge> \
  -e BODY_SIZE_LIMIT=10M \
  headquarters:latest
```

> [!TIP]
> If Headquarters and Supabase Kong share a Docker network, you can also pass `-e API_V1_UPSTREAM=http://kong:8000/functions/v1/api-v1` so server-side `/api/v1/*` proxying stays on the private Docker network while `PUBLIC_SUPABASE_URL` remains the browser-reachable HTTPS URL.

#### Option B: Bare Node.js (22+)

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm build

ORIGIN=https://crm.example.com \
PORT=3000 \
BODY_SIZE_LIMIT=10M \
PUBLIC_SUPABASE_URL=https://supabase.example.com \
PUBLIC_SUPABASE_ANON_KEY=<your-anon-key> \
ASSISTANT_INTERNAL_SECRET=<same-secret-as-edge> \
pnpm start
```

Put Caddy, Nginx, or Traefik in front for HTTPS termination. If you rely on forwarded headers instead of `ORIGIN`, set `PROTOCOL_HEADER=x-forwarded-proto` and `HOST_HEADER=x-forwarded-host` (see the [adapter-node docs](https://svelte.dev/docs/kit/adapter-node)). `node build/index.js` does not load `.env` automatically — pass variables via your process manager/Docker or run `node --env-file=.env build/index.js`.

### Step 5: Configure features in the app

Once running, sign up and create your organisation, then configure optional integrations inside the UI:

- **AI Assistant provider** — **Organisation → Integrations → AI** (Owner only). You can also set fallback `ASSISTANT_AI_PROVIDER` / `ASSISTANT_AI_API_KEY` / `ASSISTANT_AI_MODEL` env vars for single-tenant installs.
- **Agent Email** — **Organisation → Integrations → Agent Email** (Owner / Admin) to give the assistant an SMTP/IMAP inbox.
- **Invoice / Quote Email & Accountant Copies** — **Organisation → Integrations → Email** (Owner only) to set up transactional SMTP and automatic separate copies of sent invoices to your accountant.
- **Personal Mail & Calendar** — **My settings → Mail / Calendar** (set OAuth credentials in Edge secrets if using Gmail / Microsoft 365 / Google Calendar; see [`.env.example`](.env.example)).

---

## Testing

```sh
pnpm check                              # svelte-check (type checking)
pnpm lint                               # prettier --check + eslint
pnpm exec vitest run --project server   # server & unit tests
pnpm exec vitest run                    # all Vitest projects (needs Playwright Chromium)
pnpm test:e2e                           # Playwright E2E suite
```

Database and Edge Function checks (with local stack running):

```sh
supabase db reset --local               # fresh schema + seed
supabase test db                        # pgTAP suite in supabase/tests/
supabase db lint --local --schema public,private --level warning

cd supabase/functions/api-v1
deno fmt --check . ../_shared && deno lint . ../_shared
deno check index.ts http.test.ts && deno test --no-check
```

**Storybook:** `pnpm storybook` serves on [http://localhost:6006](http://localhost:6006).

---

## Contributing & Security

- Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).
- To report a security vulnerability privately, see [SECURITY.md](SECURITY.md).
- Backend API & Edge Function conventions: [`supabase/README.md`](supabase/README.md).

## License

Headquarters is open-source software licensed under the [MIT License](LICENSE).
