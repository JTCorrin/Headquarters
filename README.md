# Headquarters

Open-source, self-hosted CRM with a built-in AI Assistant — licensed under the [MIT License](LICENSE).

Manage contacts, leads, clients, products, quotes, invoices, recurring invoices, bills, client payments, projects, tasks, notes, meetings, email, campaigns, and playbooks across multiple organisations with full row-level security.

## Highlights

- **Built-in AI Assistant** — Chat with your CRM using your own provider (OpenAI, Anthropic, Google Gemini, OpenRouter, or any OpenAI-compatible endpoint). Tool actions respect each user's role, require inline approval for sensitive writes, and keep conversations private per member.
- **Agent Email (optional)** — Give your organisation's assistant its own SMTP/IMAP address under **Organisation → Integrations** so users can ask it to email colleagues or themselves, and optionally let it react to incoming emails from organisation members.
- **Quotes, Invoices, Bills & Accountant Workflow** — Full quote → invoice → payment lifecycle, recurring invoice schedules, optional automatic separate invoice copies to your accountant, and a restricted `billing` (Accountant) role with private AI Assistant access.
- **Email, Calendar, Campaigns & Playbooks** — Connect personal IMAP/SMTP (or Gmail / Microsoft 365 OAuth) mailboxes, Google Calendar / CalDAV sync, campaign queues, and automated playbooks.
- **100% Self-Hosted, No Paywalls** — Unlimited organisations, unlimited seats, no Stripe SaaS billing or license keys.

## Architecture

```text
Browser
  │
  ▼ HTTPS (Reverse proxy / PaaS ingress)
  ├──► Headquarters App (`Dockerfile`, port 3000)
  │      ├── Same-origin proxy `/api/v1/*` ──► Supabase Edge Function `api-v1`
  │      ├── AI Assistant `/api/assistant/chat` ──► Configured LLM provider + `api-v1` MCP
  │      ├── Health probe `/api/health`
  │      └── Pre-deploy command `./scripts/pre-deploy.sh` ──► pushes migrations (+ Cloud functions)
  │
  └──► Supabase Kong API Gateway (port 8000 / 54321 locally)
         ├── GoTrue Auth (`/auth/v1`)
         ├── Storage (`/storage/v1`, signed URLs for org assets & documents)
         ├── Edge Functions (`functions.Dockerfile`, port 9000: `api-v1`, `mailbox-sync`, `jobs-*`)
         └── PostgreSQL 17 (RLS, Vault, `pg_cron`, `pg_net`)
```

**Tech stack:** SvelteKit 2 + Svelte 5 + Tailwind CSS 4 (`@sveltejs/adapter-node`), Supabase (Postgres 17, Auth, Storage, Deno Edge Functions), pgTAP, Vitest, Playwright.

---

## Self-Hosting Guide (Production)

Headquarters is designed to deploy straight from this repository with **two Dockerfiles** and **one pre-deploy command**:

| Piece                                       | File / Command                                 | Port   | Purpose                                                                |
| ------------------------------------------- | ---------------------------------------------- | ------ | ---------------------------------------------------------------------- |
| **Headquarters App**                        | [`Dockerfile`](Dockerfile)                     | `3000` | SvelteKit web app & `/api/health`                                      |
| **Pre-deploy Hook**                         | `./scripts/pre-deploy.sh`                      | —      | Runs `supabase db push` (and deploys Edge Functions on Supabase Cloud) |
| **Edge Functions** _(self-hosted Supabase)_ | [`functions.Dockerfile`](functions.Dockerfile) | `9000` | Serves `api-v1` and the 4 background cron workers                      |

### Environment Variables at a Glance

You only need a small, clear set of variables — put each group on the service that reads it (see [`.env.example`](.env.example) for optional extras):

#### 1. Headquarters App (`Dockerfile`)

| Variable                    | Required           | Example                                                      | Purpose                                                                                                           |
| --------------------------- | ------------------ | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `ORIGIN`                    | **Yes**            | `https://hq.example.com`                                     | Public URL of Headquarters (CSRF check, no trailing slash)                                                        |
| `PUBLIC_SUPABASE_URL`       | **Yes**            | `https://api.example.com`                                    | Browser-reachable Supabase Kong URL                                                                               |
| `PUBLIC_SUPABASE_ANON_KEY`  | **Yes**            | `eyJhbGci...`                                                | Supabase anon/publishable key (never the service-role key)                                                        |
| `ASSISTANT_INTERNAL_SECRET` | **Yes** _(for AI)_ | `openssl rand -hex 32`                                       | Shared secret with `api-v1` to load org AI keys from Vault                                                        |
| `DATABASE_URL`              | **Pre-deploy**     | `postgresql://postgres:...@db:5432/postgres?sslmode=disable` | Direct Postgres URI used only by `./scripts/pre-deploy.sh` (`?sslmode=disable` for private non-TLS Docker DBs)    |
| `API_V1_UPSTREAM`           | Optional           | `http://kong:8000/functions/v1/api-v1`                       | Private-network Kong URL for faster server-side proxying                                                          |
| `PUBLIC_ALLOW_SIGNUPS`      | Optional           | `false` _(default: `true`)_                                  | Hide public sign-up UI once bootstrapped (pair with `GOTRUE_DISABLE_SIGNUP=true` on Auth; org invites still work) |
| `PUBLIC_AUTH_MODE`          | Optional           | `magic_link` _(default: `both`)_                             | Login mode: `both`, `magic_link` (passwordless, needs Auth SMTP), or `password`                                   |

#### 2. Supabase Edge Functions (`functions.Dockerfile` / Supabase Secrets)

_(In addition to `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, which Supabase injects automatically.)_

| Variable                    | Required                | Example                   | Purpose                                                                 |
| --------------------------- | ----------------------- | ------------------------- | ----------------------------------------------------------------------- |
| `VERIFY_JWT`                | **Yes** _(self-hosted)_ | `false`                   | All 5 functions validate JWTs, org API keys, or cron secrets internally |
| `API_CORS_ORIGIN`           | **Yes**                 | `https://hq.example.com`  | Your Headquarters app origin                                            |
| `APP_BASE_URL`              | **Yes**                 | `https://hq.example.com`  | Used to build links in invitation & notification emails                 |
| `STORAGE_PUBLIC_URL`        | **Yes** _(self-hosted)_ | `https://api.example.com` | Rewrites internal `kong:8000` signed Storage URLs for browsers          |
| `ASSISTANT_INTERNAL_SECRET` | **Yes** _(for AI)_      | _(same secret as App)_    | Authorizes SvelteKit's internal AI credential lookup                    |

#### 3. Supabase Auth (`auth` / GoTrue)

| Variable                   | Example                                | Purpose                                                                                 |
| -------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------- |
| `SITE_URL`                 | `https://hq.example.com`               | Public URL of the Headquarters app (NOT Studio or Kong)                                 |
| `ADDITIONAL_REDIRECT_URLS` | `https://hq.example.com/auth/callback` | Allowed OAuth / magic-link / email callback URL                                         |
| `GOTRUE_DISABLE_SIGNUP`    | `true` _(optional, after setup)_       | Blocks public sign-ups at GoTrue (pair with `PUBLIC_ALLOW_SIGNUPS=false`; invites work) |

> [!TIP]
> Keep **Supabase Studio** private (behind VPN, Tailscale, LAN, or basic auth). Headquarters never connects to Studio.

---

### Option A: Self-Hosted Supabase (Tramline, Coolify, Dokploy, Docker Compose)

1. **Deploy a self-hosted Supabase stack** (Postgres 17 with `pg_cron`, `pg_net`, and Vault enabled) and expose **Kong** publicly (e.g. `https://api.example.com`).
   - Set Auth `SITE_URL` and `ADDITIONAL_REDIRECT_URLS` from the table above.
   - To save ~1.5–2.5 GB RAM on smaller VMs, you may disable unused Supabase services (`analytics`/Logflare, `vector`, `realtime`).
2. **Deploy the Edge Functions service** from this repo using **`functions.Dockerfile`** (port `9000`):
   - Connect this repository to your Supabase stack's `functions` service (builder: Dockerfile, path: `functions.Dockerfile`).
   - Set the 5 Edge Function env vars above (including `VERIFY_JWT=false`).
   - `functions.Dockerfile` bundles a standalone router at `/home/deno/functions/main` and works out of the box — platforms like Tramline that supply their own router/command override it cleanly.
3. **Deploy the Headquarters App service** from this repo using **`Dockerfile`** (port `3000`, healthcheck `/api/health`):
   - Set the **Pre-deploy Command** to `./scripts/pre-deploy.sh` (runs `supabase db push --db-url "$DATABASE_URL" --yes` automatically on every deploy before the web server starts).
   - Leave the **Start Command** blank/default (`node build/index.js`) so normal restarts never re-run migrations.
   - Set the App env vars above (`ORIGIN`, `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_ANON_KEY`, `ASSISTANT_INTERNAL_SECRET`, and `DATABASE_URL`).

---

### Option B: Managed Supabase Cloud + Railway / Render / Fly.io

1. Create a Supabase project (Postgres 17), set Auth **Site URL** to your app URL and add `<app-url>/auth/callback` to Redirect URLs.
2. Set the Edge Function secrets once on Supabase:
   ```sh
   supabase secrets set \
     API_CORS_ORIGIN=https://hq.example.com \
     APP_BASE_URL=https://hq.example.com \
     ASSISTANT_INTERNAL_SECRET=<same-secret-as-app>
   ```
3. Deploy this repository on Railway / Render / Fly using **`Dockerfile`** (port `3000`, healthcheck `/api/health`):
   - Set the **Pre-deploy Command** to `./scripts/pre-deploy.sh`.
   - Set the App env vars (`ORIGIN`, `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_ANON_KEY`, `ASSISTANT_INTERNAL_SECRET`) plus:
     - `DATABASE_URL` (your Supabase direct Postgres connection string)
     - `SUPABASE_PROJECT_REF` and `SUPABASE_ACCESS_TOKEN` — `./scripts/pre-deploy.sh` will automatically push migrations **and** deploy all 5 Edge Functions via `--use-api` on every deploy (no Docker daemon needed).

---

### Recommended Server Sizing

| Deployment                                                | Recommended Spec                                | Notes                                                                                     |
| --------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **App + Self-Hosted Supabase (recommended)**              | **4 vCPU, 8 GB RAM, 80 GB SSD**                 | Comfortably fits Postgres 17, full Supabase stack, cron workers, and ~20–30 active users. |
| **App + Trimmed Self-Hosted Supabase (solo / tiny team)** | **2 vCPU, 4 GB RAM, 50 GB SSD** (+ 2–4 GB swap) | Disable unused Supabase containers (`analytics`/Logflare, `vector`, `realtime`).          |
| **App only (with managed Supabase Cloud)**                | **1–2 vCPU, 2 GB RAM, 20 GB SSD**               | The SvelteKit runtime itself uses ~150–300 MB RAM.                                        |

---

### Background Cron Jobs (Optional)

If you use personal/agent email sync, recurring invoices, campaigns, or playbooks, set the matching shared secret on the Edge Functions service (`openssl rand -hex 32` each) and trigger them on a schedule (via Postgres `pg_cron` + `pg_net` with a Vault secret named `project_url`, or host `cron` / platform cron):

| Function                  | Cadence       | Auth Header                        | Secret Env Var                   |
| ------------------------- | ------------- | ---------------------------------- | -------------------------------- |
| `mailbox-sync`            | Every 1 min   | `x-mailbox-sync-secret`            | `MAILBOX_SYNC_SECRET`            |
| `jobs-campaigns`          | Every 1 min   | `x-campaigns-cron-secret`          | `CAMPAIGNS_CRON_SECRET`          |
| `jobs-recurring-invoices` | Every 5 min   | `x-recurring-invoices-cron-secret` | `RECURRING_INVOICES_CRON_SECRET` |
| `jobs-playbooks`          | Every 1–5 min | `x-playbooks-cron-secret`          | `PLAYBOOKS_CRON_SECRET`          |

```sh
curl -fsS -X POST https://api.example.com/functions/v1/mailbox-sync \
  -H "x-mailbox-sync-secret: $MAILBOX_SYNC_SECRET"
```

### In-App Setup After First Login

Sign up, create your organisation, and configure optional integrations directly in the UI:

- **AI Assistant provider** — **Organisation → Integrations → AI** (Owner only). You can also set fallback `ASSISTANT_AI_PROVIDER` / `ASSISTANT_AI_API_KEY` / `ASSISTANT_AI_MODEL` env vars on the App service for single-tenant installs.
- **Agent Email** — **Organisation → Integrations → Agent Email** (Owner / Admin) to give the assistant an SMTP/IMAP inbox. Ask “Email me a PDF copy of invoice INV-123” in chat or by email. Automatic replies can attach one invoice and go only to the requesting organisation member. Copies and downloads omit the status label and leave the invoice status unchanged. Use **Send** on a draft to email its saved recipients and mark it sent.
- **Agent Inbox** — Enable **React to incoming emails (IMAP)** under Agent Email. Owners and admins can review external mail under **Comms → Agent Inbox**. Read the message, write a reply or select **Draft with AI**, then edit and **Approve & Send** to the original sender or **Deny** without sending. Drafts are shared between reviewers. **History** records each decision. If delivery is unconfirmed, check the mailbox before sending again.
  - The first sync skips existing mail. For previously logged external messages, **Load from mailbox** can retrieve the text if the original message still matches in the connected inbox. Check the original mailbox for attachments and truncated text.
  - External email cannot trigger agent tools. Only **Draft with AI** sends its subject and up to 24,000 characters of text to the configured AI provider. Automated messages and mailing lists are ignored.
- **Invoice / Quote Email & Accountant Copies** — **Organisation → Integrations → Email** (Owner only) for transactional SMTP and automatic separate invoice copies to your accountant.
- **Personal Mail & Calendar** — **My settings → Mail / Calendar** (optional OAuth vars in [`.env.example`](.env.example)).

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

Open [http://127.0.0.1:5173](http://127.0.0.1:5173) and sign up. Local Auth sends confirmation emails to Mailpit at [http://127.0.0.1:54324](http://127.0.0.1:54324).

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
