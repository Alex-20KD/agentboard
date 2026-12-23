# AgentBoard

[![CI](https://github.com/Alex-20KD/agentboard/actions/workflows/ci.yml/badge.svg)](https://github.com/Alex-20KD/agentboard/actions/workflows/ci.yml)

**A real-time Kanban board where humans and AI agents coordinate work without stepping on each other.**

[**Live app**](https://agentboard-drab.vercel.app) · [Screenshots](#screenshots) · [API](#api-overview) · [MCP server](#mcp-server)

![AgentBoard demo: an AI agent claims a task, adds a live comment, moves a card and checks the activity log](docs/demo.gif)

AgentBoard is a full-stack portfolio project that explores a simple question: what does a task board look like when some of its users are AI agents? People and agents share the same boards, claim tasks through leases (locks), see each other's presence live, and leave an auditable trail of who did what and when. An included [MCP](https://modelcontextprotocol.io) server exposes the board as tools so agents like Claude Code or OpenCode can use it directly.

> **Live app:** <https://agentboard-drab.vercel.app>
>
> Sign in with **Continue with GitHub**, **Continue with Google**, or create an account with **email and password**. Sessions persist for **7 days** (`SESSION_TTL_DAYS`), survive page reloads and browser restarts, and end immediately when you click **Sign out**. Board owners can connect any MCP-capable AI agent to a board from **Connect AI**.

## Why this project

Most portfolio boards stop at CRUD. AgentBoard focuses on coordination:

- **Presence** — who is online and which task they are looking at, over WebSockets.
- **Locks (leases)** — claiming a task is atomic. If someone else (human or agent) already holds it, you get a clear conflict instead of a collision. Leases expire automatically so abandoned work never stays blocked.
- **Task memory** — an append-only activity log answers "who did what, and when?".
- **MCP server** — connect any MCP-capable AI client (Claude Code, OpenCode, Antigravity, Cursor, Codex, VS Code…) to a board. Agents can create and move cards (`list_boards`, `track_task`), list work (`list_active_work`), claim/release leases (`claim_task`, `release_task`) and comment (`send_message`) through a hosted `/mcp` endpoint or the local stdio server, without a browser.
- **Production hardening** — OAuth 2.0 with safe account linking, 7-day httpOnly sessions with server-side revocation, optional email verification and password reset via Resend, PostgreSQL-backed rate limiting, security headers/CSP, and integration tests against a real database.

## Features

- [x] Monorepo scaffold (React + TypeScript client, Node + TypeScript API, TypeScript MCP server)
- [x] Email/password authentication with httpOnly session cookies and server-side session revocation on sign-out
- [x] GitHub and Google OAuth sign-in with a pre-hijack guard: verified provider emails only auto-link to accounts that already proved ownership of that email
- [x] Optional email verification and password reset via Resend (single-use hashed tokens; hidden automatically when Resend is not configured)
- [x] Agent API token authentication at the auth layer
- [x] PostgreSQL-backed rate limiting on auth, REST API and MCP endpoints (`429` + `Retry-After`)
- [x] Boards and columns
- [x] Tasks with drag & drop, priorities, descriptions and assignments
- [x] Task comments
- [x] Activity log (recorded on every mutation, exposed via API and UI drawer)
- [x] Task locks: atomic claims, 409 conflicts with the current holder, lease renewal, release, TTL and automatic expiry
- [x] Lock-aware UI: claim/release from the task modal, read-only state for tasks claimed by someone else, drag disabled on foreign leases
- [x] Real-time presence over WebSockets: who is online on a board and which task each person (or agent) is viewing
- [x] Live board sync: tasks, moves, columns, edits, leases and comments update in every open tab instantly
- [x] Per-task messaging: comments are delivered live to everyone with the task open
- [x] **Connect AI** flow: board owners create an agent with a one-time token, rotate or revoke it, and copy ready-made configs for Claude Code, OpenCode, Antigravity, Cursor, Codex and VS Code
- [x] Hosted MCP endpoint over Streamable HTTP (`POST /mcp`) using agent API tokens
- [x] MCP server over stdio (`list_boards`, `list_active_work`, `track_task`, `claim_task`, `release_task`, `send_message`) with a project-scoped Claude Code config
- [x] Automatic card tracking: `track_task` creates/moves cards by board and column name (To do → In progress → Done) with realtime updates, plus an agent workflow documented in [`AGENTS.md`](./AGENTS.md)
- [x] Security headers: Helmet on the API (CSP `default-src 'none'`, HSTS in production, frame denial) and CSP/HSTS/Permissions-Policy for the static web app in `vercel.json`
- [x] Self-serve accounts with Google, GitHub or email/password, 7-day persistent sessions and explicit sign-out
- [x] Production operations: `/api/health` with a database probe, Postgres-backed error tracking (`ErrorEvent` + cron-protected admin endpoints), a 10-minute uptime/error monitor via GitHub Actions that opens and closes GitHub issues, nightly `pg_dump` backups to Neon Object Storage and Neon instant restore (PITR)
- [x] Local-only demo seed for development (never seeded or reset in production)
- [x] Production deploy, CI pipeline, screenshots and demo GIF

## Tech stack

| Layer      | Choice                                                          |
| ---------- | --------------------------------------------------------------- |
| Frontend   | React 19, TypeScript, Vite, React Router, dnd-kit               |
| Backend    | Node.js, TypeScript, Express 5                                  |
| Database   | PostgreSQL 16 with Prisma 7 (`prisma-client` + `@prisma/adapter-pg`) |
| Auth       | httpOnly JWT session cookie (`jose`) and bcrypt password hashes |
| Realtime   | WebSockets (`ws`), DB-backed presence and Postgres `LISTEN/NOTIFY` fan-out across instances |
| Agent tool | Model Context Protocol server over stdio (`@modelcontextprotocol/sdk`) |
| Tests      | Vitest + Supertest against a real PostgreSQL test database      |
| CI         | GitHub Actions (Postgres 16 service, Node 22, pnpm)              |
| Deploy     | Vercel Functions for REST + WebSockets, Neon Postgres           |

## Screenshots

![AgentBoard demo board with live presence, task viewers and a task leased by an AI agent](docs/screenshots/board.png)

| Task modal while holding the lease | Read-only task while another member holds the lease |
| --- | --- |
| ![Task modal with live comments and a held lease](docs/screenshots/task-modal.png) | ![Task modal read-only for a non-holder](docs/screenshots/task-locked.png) |

| Activity log drawer | Boards dashboard | Sign-in page |
| --- | --- | --- |
| ![Activity log drawer](docs/screenshots/activity.png) | ![Boards dashboard](docs/screenshots/boards.png) | ![Sign-in page with GitHub, Google and email options](docs/screenshots/login.png) |

## Getting started

### Prerequisites

- Node.js 22+
- pnpm 12+
- PostgreSQL 16 (or Docker)

### 1. Start PostgreSQL

```bash
docker run -d --name agentboard-db \
  -e POSTGRES_USER=agentboard \
  -e POSTGRES_PASSWORD=agentboard \
  -e POSTGRES_DB=agentboard \
  -p 5432:5432 postgres:16-alpine
```

If port `5432` is already in use, map another port (for example `-p 5433:5432`) and update `DATABASE_URL` accordingly.

### 2. Install and configure

```bash
git clone https://github.com/Alex-20KD/agentboard.git
cd agentboard
pnpm install
cp server/.env.example server/.env
```

Edit `server/.env` if your database URL or port differs.

### 3. Migrate, seed and run

```bash
pnpm --filter server db:deploy
pnpm --filter server db:seed
pnpm dev
```

- Web app: <http://localhost:5173>
- API health check: <http://localhost:4000/api/health> (Vite proxies `/api` and `/ws` to the API in development)

For local development only, the seed creates a demo account with a sample board, two members (a human and an AI agent), five tasks (one leased by the agent), a seeded comment and activity history. Production never seeds demo data and has no scheduled reset:

| Email                  | Password    | Role      |
| ---------------------- | ----------- | --------- |
| `demo@agentboard.dev`  | `demo12345` | Human     |
| `agent@agentboard.dev` | —           | AI agent  |

The seeded agent has an API token for local development: `agentboard-demo-agent-token` (override with `DEMO_AGENT_TOKEN` when seeding; only the SHA-256 hash is stored). Use it as `Authorization: Bearer <token>`.

### Environment variables

Server variables (`server/.env` locally, project environment on Vercel):

| Variable                              | Required | Description                                                                                      |
| ------------------------------------- | -------- | ------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`                        | Yes      | PostgreSQL connection string used by Prisma                                                     |
| `JWT_SECRET`                          | Yes      | Secret for session JWTs, at least 32 characters                                                  |
| `CLIENT_ORIGIN`                       | No       | Allowed browser origin for CORS. Default `http://localhost:5173`                                 |
| `PORT`                                | No       | Local HTTP port. Default `4000`                                                                  |
| `REALTIME_DATABASE_URL`               | No       | Direct connection for `LISTEN/NOTIFY`. Falls back to `DATABASE_URL_UNPOOLED`, then `DATABASE_URL` |
| `DATABASE_URL_UNPOOLED`               | No       | Direct Neon connection used by the realtime listener when `REALTIME_DATABASE_URL` is unset      |
| `SESSION_TTL_DAYS`                    | No       | Session lifetime in days. Default `7`                                                            |
| `LOCK_TTL_MINUTES`                    | No       | Task lease duration in minutes. Default `30`                                                     |
| `CRON_SECRET`                         | Local reset only | Bearer secret required by `/api/admin/reset-demo` outside production, at least 16 characters |
| `DEMO_AGENT_TOKEN`                    | Local seed only | Token hashed for the seeded local agent. Default `agentboard-demo-agent-token`                |
| `GITHUB_CLIENT_ID`                    | For GitHub | GitHub OAuth App client id. Set together with `GITHUB_CLIENT_SECRET`                          |
| `GITHUB_CLIENT_SECRET`                | For GitHub | GitHub OAuth App client secret                                                               |
| `GOOGLE_CLIENT_ID`                    | For Google | Google OAuth 2.0 web client id. Set together with `GOOGLE_CLIENT_SECRET`                     |
| `GOOGLE_CLIENT_SECRET`                | For Google | Google OAuth 2.0 web client secret                                                           |
| `OAUTH_CALLBACK_BASE_URL`             | No       | Public origin used in OAuth callback URLs. Defaults to `CLIENT_ORIGIN`                          |
| `RESEND_API_KEY`                      | For email | Resend API key. Enables verification and password-reset emails; set together with `EMAIL_FROM` |
| `EMAIL_FROM`                          | For email | Verified sender for Resend, e.g. `AgentBoard <no-reply@yourdomain.com>`                        |
| `RATE_LIMIT_ENABLED`                  | No       | Shared DB-backed rate limiting. Default `true` (set `false` only for load tests)                |
| `RATE_LIMIT_API_MAX`                  | No       | General API requests per IP per minute. Default `300`                                           |
| `RATE_LIMIT_LOGIN_MAX`                | No       | Sign-in attempts per IP per 15 minutes. Default `20` (plus 10 per account/15 min)               |
| `RATE_LIMIT_REGISTER_MAX`             | No       | Registrations per IP per hour. Default `10`                                                      |
| `RATE_LIMIT_MCP_MAX`                  | No       | Hosted MCP requests per agent token per minute. Default `120`                                   |

MCP server variables:

| Variable               | Required | Description                                              |
| ---------------------- | -------- | -------------------------------------------------------- |
| `AGENTBOARD_API_URL`   | No       | API base URL. Defaults to `http://localhost:4000`.       |
| `AGENTBOARD_API_TOKEN` | Yes      | API token of an agent user that is a member of the board |

### OAuth sign-in (GitHub and Google)

AgentBoard supports real OAuth 2.0 authorization-code sign-in with GitHub and Google. It is configuration-driven: a provider's button appears on the login and register pages only when both its client id and secret are set. Without credentials the buttons are hidden and the app still works with email/password accounts; users can always create a new account from the login page.

1. Create the OAuth application:
   - **GitHub:** Settings → Developer settings → OAuth Apps → New OAuth App.
   - **Google:** Google Cloud Console → APIs & Services → Credentials → Create credentials → OAuth client ID (Web application). Publish the OAuth consent screen (or add test users while it is in Testing) so other people can sign in.
2. Register the authorized callback URL for each environment:
   - Production: `https://agentboard-drab.vercel.app/api/auth/github/callback` and `https://agentboard-drab.vercel.app/api/auth/google/callback`
   - Local development: `http://localhost:5173/api/auth/github/callback` and `http://localhost:5173/api/auth/google/callback` (Vite proxies `/api` to the API on port 4000)
3. Set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `server/.env` locally and in the Vercel project for production. If the API is served from a different origin than the web app, also set `OAUTH_CALLBACK_BASE_URL` to the API's public origin.

How it works:

- The browser is redirected to the provider's authorize URL with a random `state` kept in a short-lived httpOnly cookie scoped to `/api/auth/<provider>`.
- On callback the server validates `state`, exchanges the code for an access token, and fetches the profile (GitHub `/user` plus `/user/emails`; Google userinfo).
- Only a provider email marked **verified** is accepted. A new account is created when none exists; an existing HUMAN account with that verified email is linked only when it has already proven ownership of that email (OAuth sign-in, email verification or password reset) or has no password. Unverified password accounts are never auto-linked, which closes the pre-hijacking attack where someone registers a victim's email with a password first. AGENT accounts are never linked by email.
- Sign-in finishes by setting the same httpOnly `agentboard_session` cookie used by password login. Provider failures redirect to `/login?error=<CODE>` and the page shows a readable message.

### Email verification and password reset (optional, Resend)

Password verification and reset are configuration-driven so the app works without an email provider but enables the full flow as soon as one is configured:

1. Create a [Resend](https://resend.com) account and verify a sending domain.
2. Set `RESEND_API_KEY` and `EMAIL_FROM` (for example `AgentBoard <no-reply@yourdomain.com>`) in the server environment and redeploy.

Behavior when configured:

- Registration creates the account as unverified and sends a 24-hour verification link to `/verify-email?token=…` (best-effort: registration still succeeds if the email provider is temporarily down).
- The login page shows **Forgot your password?** only when `/api/auth/providers` reports `features.passwordReset: true`. Requesting a reset always returns the same `202` response (no account enumeration) and emails a 30-minute link to `/reset-password?token=…` when a password account matches.
- Completing a reset updates the password hash, marks the email verified, revokes every existing session (`sessionVersion` increment) and clears the current cookie. Completing email verification marks the email verified.
- Tokens are random 32-byte values, stored only as SHA-256 hashes, single-use and invalidated when a newer token of the same kind is issued.
- Without `RESEND_API_KEY`/`EMAIL_FROM`, the reset link stays hidden, `/api/auth/forgot-password` returns `503 EMAIL_NOT_CONFIGURED`, and password/OAuth login works normally. Unverified password accounts still cannot be auto-linked by OAuth.

### Sessions and sign-out

- Successful email/password, registration and OAuth sign-ins set an httpOnly `agentboard_session` JWT cookie (`SameSite=Lax`, `Secure` in production) with a sliding-free 7-day lifetime controlled by `SESSION_TTL_DAYS` (default `7`). Both the cookie `Max-Age` and the JWT expiry use this value, so users stay signed in across visits and browser restarts for up to 7 days.
- Every session JWT embeds the user's `sessionVersion`. Clicking **Sign out** calls `POST /api/auth/logout`, which increments `sessionVersion` in PostgreSQL, clears the cookie with a past expiry and redirects to `/login`. Because the server checks the version on every request and WebSocket upgrade, a copied cookie or JWT is rejected immediately instead of staying valid until its 7-day expiry. Password reset also increments it. Existing sessions issued before this rollout default to version `0`, so they remain valid until sign-out.
- The local demo account (`demo@agentboard.dev`) is rejected in production even if a row existed, and production no longer runs any seed or data-reset job.

### Rate limiting and security headers

- `server/src/lib/rate-limit.ts` implements fixed-window limits in the `RateLimitBucket` table, so they are shared across Vercel serverless instances. Only a SHA-256 digest of `(scope, identifier, window)` is stored; raw IPs and emails never reach the table. Responses include `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, and blocked requests get `429 RATE_LIMITED` with `Retry-After`.
- Covered endpoints: general API (`RATE_LIMIT_API_MAX` per IP/min), login (per IP and per account), registration, OAuth start/callback, forgot-password, reset/verification tokens, and hosted `/mcp` (per agent token). Unauthorized MCP requests are still bounded by the general API limiter.
- If the limiter's database query fails, the request is allowed through and the error is logged, so a limiter outage does not lock everyone out of authentication.
- The API uses Helmet: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, COOP/CORP, HSTS in production and a deny-all CSP appropriate for JSON responses. The static web app receives its CSP (`script-src 'self'`, `connect-src 'self' ws: wss:`, `frame-ancestors 'none'`, …), HSTS and Permissions-Policy from `vercel.json`. If you host the web app on another platform, configure equivalent headers there.
- Rate limiting is disabled only in the automated test setup (`RATE_LIMIT_ENABLED=false`); dedicated tests enable it to verify `429` behavior.
- Production operations (health checks, error tracking, uptime alerts and backups) are automated as described in [Operations: monitoring and backups](#operations-monitoring-and-backups). Keep `JWT_SECRET`, `CRON_SECRET` and database credentials in the platform's secret store.

### Scripts

| Command                                | Description                                      |
| -------------------------------------- | ------------------------------------------------ |
| `pnpm dev`                             | Run client and server in watch mode              |
| `pnpm build`                           | Build client, server and MCP server              |
| `pnpm typecheck`                       | Type-check every workspace                       |
| `pnpm lint`                            | Lint every workspace                             |
| `pnpm test`                            | Run the API, WebSocket and MCP tests             |
| `pnpm --filter server db:migrate`      | Create/apply migrations in development           |
| `pnpm --filter server db:deploy`       | Apply existing migrations                        |
| `pnpm --filter server db:seed`         | Seed the demo board (idempotent)                 |
| `pnpm --filter server demo:reset`      | Wipe local data and recreate the pristine demo   |
| `pnpm --filter server db:studio`       | Open Prisma Studio                               |
| `pnpm --filter @agentboard/mcp build`  | Compile the MCP server to `mcp/dist`             |
| `pnpm --filter @agentboard/mcp start`  | Run the compiled MCP server over stdio           |

### Tests

The integration tests run against a real PostgreSQL database named `agentboard_test`. By default its URL is derived from `DATABASE_URL` in `server/.env` with the database name replaced by `agentboard_test` (override with `TEST_DATABASE_URL`).

```bash
docker exec agentboard-db createdb -U agentboard agentboard_test
pnpm test
```

Server tests cover authentication, OAuth, sessions and server-side revocation, rate limiting, security headers, optional email verification/password reset, boards, tasks, leases, agents/MCP (including card tracking with `track_task`), WebSocket realtime behavior, the local demo reset and production operations (health database probe, error capture/dedupe and cron-secret admin endpoints) (52 tests). The MCP package tests the tools and the REST client in memory with the official MCP client (`InMemoryTransport`) and a fake API, so they need no database (9 tests).

CI runs on every push to `main` and on pull requests (`.github/workflows/ci.yml`): a PostgreSQL 16 service, `pnpm install --frozen-lockfile`, migrations for both `agentboard` and `agentboard_test`, then `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build`. The scheduled production workflows are `.github/workflows/ops-monitor.yml` (every 10 minutes) and `.github/workflows/db-backup.yml` (daily).

## API overview

All endpoints are prefixed with `/api`. Authentication uses the `agentboard_session` httpOnly cookie or an `Authorization: Bearer <token>` header (agent API tokens).

| Method   | Path                                    | Description                              |
| -------- | --------------------------------------- | ---------------------------------------- |
| `GET`    | `/health`                               | Health check                             |
| `POST`   | `/auth/register`                        | Create a human account and sign in       |
| `POST`   | `/auth/login`                           | Sign in                                  |
| `POST`   | `/auth/logout`                          | Revoke the account's sessions server-side and clear the cookie |
| `GET`    | `/auth/me`                              | Current user or `null`                   |
| `GET`    | `/auth/providers`                       | Configured OAuth providers and optional email features (`passwordReset`, `emailVerification`) |
| `POST`   | `/auth/forgot-password`                 | Request a password reset email (always `202`; `503` if Resend is not configured) |
| `POST`   | `/auth/reset-password`                  | Set a new password with a single-use emailed token and revoke old sessions |
| `POST`   | `/auth/verify-email`                    | Verify an email address with a single-use emailed token |
| `GET`    | `/auth/:provider`                       | Start GitHub or Google OAuth sign-in     |
| `GET`    | `/auth/:provider/callback`              | OAuth callback; sets the session cookie or redirects with `?error=` |
| `GET`    | `/boards`                               | Boards the current user belongs to       |
| `POST`   | `/boards`                               | Create a board with default columns      |
| `GET`    | `/boards/:id`                           | Board detail with columns, tasks, members |
| `PATCH`  | `/boards/:id`                           | Rename / edit description                |
| `DELETE` | `/boards/:id`                           | Delete a board (owner only)              |
| `POST`   | `/boards/:id/columns`                   | Add a column                             |
| `PATCH`  | `/boards/:id/columns/:columnId`         | Rename a column                          |
| `DELETE` | `/boards/:id/columns/:columnId`         | Delete a column and its tasks            |
| `POST`   | `/boards/:id/tasks`                     | Create a task                            |
| `GET`    | `/boards/:id/agents`                    | List the board's AI agents               |
| `POST`   | `/boards/:id/agents`                    | Create an agent and return its token once (owner only) |
| `POST`   | `/boards/:id/agents/:agentId/token`     | Rotate an agent token (owner only)       |
| `DELETE` | `/boards/:id/agents/:agentId`           | Remove an agent and revoke its token (owner only) |
| `GET`    | `/boards/:id/activity`                  | Recent activity for the board            |
| `GET`    | `/tasks/:id`                            | Task detail with comments                |
| `PATCH`  | `/tasks/:id`                            | Update title, description, priority, assignee |
| `DELETE` | `/tasks/:id`                            | Delete a task                            |
| `POST`   | `/tasks/:id/move`                       | Move/reorder a task (`columnId`, `index`) |
| `POST`   | `/tasks/:id/claim`                      | Atomically claim / renew a task lease    |
| `POST`   | `/tasks/:id/release`                    | Release your lease (or clear an expired one) |
| `POST`   | `/tasks/:id/comments`                   | Add a comment                            |
| `ALL`    | `/admin/reset-demo`                     | Local development and tests only (returns `404` in production; requires `Authorization: Bearer $CRON_SECRET`) |

Access is membership-based: users only see boards they belong to, and non-members receive `404` so board ids cannot be probed.

Outside `/api`, `POST /mcp` exposes the hosted Model Context Protocol endpoint (Streamable HTTP). It requires an agent API token as `Authorization: Bearer <token>` and returns `401` for anonymous or human requests.

### Realtime protocol (`/ws`)

The API exposes a WebSocket endpoint at `/ws` on the same origin. Browsers authenticate with the `agentboard_session` cookie sent on the upgrade request; non-browser clients can pass an agent API token as `Authorization: Bearer <token>` or `?token=<token>`. Unauthenticated upgrades are rejected with `401`.

Client → server messages (JSON):

| Message                                  | Effect                                                        |
| ---------------------------------------- | ------------------------------------------------------------- |
| `{ "type": "subscribe", "boardId": "…" }` | Join a board's room after a membership check                  |
| `{ "type": "viewing", "taskId": "…" \| null }` | Announce which task you are looking at                   |
| `{ "type": "unsubscribe" }`               | Leave the current board room                                  |
| `{ "type": "ping" }`                      | Application-level ping (the server also sends WS pings every 15s) |

Server → client messages: `ready`, `subscribed`, `presence` (`viewers: [{ connectionId, user, taskId }]`), `pong`, `error`, and board events. Every REST mutation publishes one event to all subscribers of the board after its transaction commits:

- `task.created`, `task.updated` (edits, moves and lease claim/release/renewal; payload is the full task with assignee, creator, lease holder and comment count), `task.deleted`
- `comment.created` (full comment plus the new `commentCount` — these are the live per-task messages)
- `column.created`, `column.updated`, `column.deleted`
- `board.updated` (`{ id, name, description }`), `board.deleted`

**Multi-instance by design.** The realtime hub does not rely on process memory, so it also works when the API runs as several processes or serverless functions:

- **Presence** lives in the `RealtimePresence` table (one row per open connection with board, user, optional task and a heartbeat timestamp). Every instance reads the same viewers; each socket pings every 15s, refreshes its row, and rows older than 45s (for example from a crashed instance) are hidden and pruned.
- **Event fan-out** broadcasts to local sockets immediately and sends the event through `pg_notify` on `agentboard_events`. Every instance keeps a dedicated `LISTEN` connection and rebroadcasts events from other instances to its own subscribers, skipping its own origin. Presence changes are announced the same way on `agentboard_presence`.
- The listener uses `REALTIME_DATABASE_URL`, falling back to `DATABASE_URL_UNPOOLED` and then `DATABASE_URL`. Long-running hosts start it eagerly; on Vercel (`VERCEL=1`) it starts lazily when a WebSocket connects. Payloads larger than 7900 bytes are not forwarded across instances, and the listener reconnects with capped exponential backoff.

The same user in two tabs appears as two viewers and a disconnect removes that viewer immediately. The client reconnects with exponential backoff and re-subscribes automatically, which also covers serverless platforms closing WebSockets at the function's maximum duration.

### Task leases in practice

- Claiming runs a single conditional `UPDATE ... WHERE locked_by IS NULL OR lock_expires_at <= now() OR locked_by = me`. Exactly one concurrent caller wins; everyone else gets `409 TASK_LOCKED` with the current holder in `error.details`.
- Claiming again renews the lease. Leases last `LOCK_TTL_MINUTES` (default 30) and expire automatically, so abandoned work never stays blocked.
- While someone else holds an active lease, edits, moves and deletes are rejected with `409 TASK_LOCKED`. Reading the task and commenting are still allowed, so the other actor can coordinate.
- Deleting a column that contains a task leased by someone else is rejected for the same reason.

## MCP server

AgentBoard exposes its board tools through the [Model Context Protocol](https://modelcontextprotocol.io) in two ways:

- **Hosted Streamable HTTP endpoint** — `POST /mcp` on the API origin, ready for remote-capable MCP clients with no local install.
- **Local stdio server** — the `@agentboard/mcp` package for clients that launch a local process.

Both share the same tools, authenticate with an agent API token (`Authorization: Bearer <token>`) and go through the same lease, activity and realtime paths as humans, so every action shows up live in open browser tabs.

### Tools

| Tool              | What it does                                                                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_boards`     | Lists the boards the agent can access with their columns and task counts. Use it to pick the board matching the project.                               |
| `track_task`      | Creates a card on a board column or updates/moves an existing one in a single call. Accepts board and column names (case-insensitive, with aliases such as `todo`, `doing`, `completed`, `en progreso`). Without `taskId`, an existing card with the same title is reused instead of duplicated. The optional `message` posts a comment after the change (ideal for the Done summary). |
| `list_active_work` | Lists tasks across the agent's boards, split into **active leases** (holder, whether it is you, expiry) and **open tasks** (including leases that already expired). Optional filters: `boardId`, `includeOpen`. |
| `claim_task`      | Atomically claims a task lease (or renews your own). On conflict it returns an MCP error explaining who holds the lease and when it expires.            |
| `release_task`    | Releases your lease so a human or another agent can claim the task. Releasing an unclaimed task is a no-op; a foreign lease returns `TASK_LOCKED`.     |
| `send_message`    | Posts a comment on a task; it is persisted and delivered instantly over WebSockets to everyone with the task open. Allowed even when someone else holds the lease. |

Errors are returned as tool results with `isError: true` and a readable message, so the agent can recover (for example, pick another open task when a lease is held).

### Automatic card tracking workflow

`list_boards` and `track_task` let an AI client keep the board in sync while it works, with no manual drag & drop:

1. `list_boards` → identify the board for the project.
2. `track_task({ board, title, column: "To do", description, priority })` → create the card as soon as the request arrives.
3. `track_task({ taskId, column: "In progress" })` → move it when work starts.
4. `track_task({ taskId, column: "Done", message: "What changed, commit, deploy and verification" })` → move it and post the summary as a comment.

Creates, updates and moves go through the same permissions, locks, activity log and realtime fan-out as the web UI, so cards appear and move live in open tabs. Without `taskId`, `track_task` matches an existing card by title (case-insensitive), making retries idempotent. Column aliases (`todo`, `doing`, `completed`, `en progreso`, `completado`…) map to the default `To do` / `In progress` / `Done` columns, and custom column names or ids work directly.

For a hands-off workflow in OpenCode, copy the tracking rule from [`AGENTS.md`](./AGENTS.md) into `~/.config/opencode/AGENTS.md` so it applies to every project; inside this repository the file is loaded automatically. The same workflow works in any MCP client (Claude Code, Cursor, Codex CLI, Antigravity, VS Code) by following the tool descriptions.

### Hosted endpoint and Connect AI

Open a board as its owner and click **Connect AI**. Name the agent and AgentBoard creates an AGENT member for that board, returning an API token **once**. The modal then shows ready-to-paste configuration for Claude Code, OpenCode (`~/.config/opencode/opencode.json`), Antigravity (`~/.gemini/config/mcp_config.json` or `.agents/mcp_config.json`), Cursor, Codex CLI, VS Code and any stdio-only client (through the `mcp-remote` bridge). Existing agents can be given a new token (which invalidates the old one) or removed, which revokes access. Only the SHA-256 hash of each token is stored.

Under the hood the modal uses the owner-only management endpoints:

| Method   | Path                                    | Description                                                   |
| -------- | --------------------------------------- | ------------------------------------------------------------- |
| `GET`    | `/boards/:id/agents`                    | List AI agents on the board                                   |
| `POST`   | `/boards/:id/agents`                    | Create an agent; responds `{ agent, token }` once             |
| `POST`   | `/boards/:id/agents/:agentId/token`     | Rotate the agent token; responds `{ agent, token }` once      |
| `DELETE` | `/boards/:id/agents/:agentId`           | Remove the agent from the board and revoke its token          |

Claude Code example (the modal fills in your endpoint and token):

```bash
claude mcp add --transport http agentboard https://agentboard-drab.vercel.app/mcp \
  --header "Authorization: Bearer <agent-token>"
```

Generic remote client config:

```json
{
  "mcpServers": {
    "agentboard": {
      "url": "https://agentboard-drab.vercel.app/mcp",
      "headers": { "Authorization": "Bearer <agent-token>" }
    }
  }
}
```

Locally the endpoint is `http://localhost:4000/mcp` (or `http://localhost:5173/mcp` through the Vite proxy). Then ask the AI something like:

> Check the AgentBoard board, claim the next unclaimed task, tell me what you are working on, and release it when done.

### Local stdio server

Build the package first (or run `pnpm build` at the root):

```bash
pnpm --filter @agentboard/mcp build
```

#### Connect it to Claude Code

A project-scoped [`.mcp.json`](./.mcp.json) is committed at the repository root. It runs `mcp/dist/index.js` through `${CLAUDE_PROJECT_DIR}` and defaults to the local API URL and demo agent token, so after building the MCP package you only need to open Claude Code in the repository and approve the `agentboard` server when prompted (or check it with `/mcp`).

To point it at a deployed board instead, create an agent for that board in the app (**Connect AI**) and use the token it shows:

```bash
export AGENTBOARD_API_URL=https://agentboard-drab.vercel.app
export AGENTBOARD_API_TOKEN=<your-agent-token>
```

Or register it from the CLI:

```bash
claude mcp add agentboard \
  --env AGENTBOARD_API_URL=https://agentboard-drab.vercel.app \
  --env AGENTBOARD_API_TOKEN=<your-agent-token> \
  -- node "$(pwd)/mcp/dist/index.js"
```

You can also smoke-test the stdio server with the MCP Inspector:

```bash
AGENTBOARD_API_URL=https://agentboard-drab.vercel.app \
AGENTBOARD_API_TOKEN=<your-agent-token> \
  npx @modelcontextprotocol/inspector node mcp/dist/index.js
```

## Deployment

Production runs at <https://agentboard-drab.vercel.app>:

- **Frontend** — Vite build served as static files by Vercel (`client/dist`).
- **API + WebSockets** — `api/server.ts` is a Vercel Function that imports the prebuilt `server/dist/prod.js` server factory and exports it as the default handler. `vercel.json` rewrites `/api/*` and `/ws` to it and allows up to 300s per invocation.
- **Database** — Neon Postgres provisioned through the Vercel Marketplace, accessed with Prisma 7 and `@prisma/adapter-pg`. Migrations run with `pnpm --filter server db:deploy`.
- **Multi-instance realtime** — Because serverless invocations do not share memory, presence is stored in Postgres and events fan out through `LISTEN/NOTIFY` on a direct connection (`REALTIME_DATABASE_URL` or `DATABASE_URL_UNPOOLED`).
- **Hosted MCP endpoint** — `/mcp` is rewritten to the same Vercel Function as the API, so AI clients connect to `https://agentboard-drab.vercel.app/mcp` with an agent token and no local install.
- **Persistent user data** — production accounts and boards are never wiped. There is no Vercel Cron job, and the local-only demo seed/reset helpers are disabled when `NODE_ENV=production`.

Production environment variables:

| Variable                             | Notes                                                                                   |
| ------------------------------------ | --------------------------------------------------------------------------------------- |
| `DATABASE_URL`                       | Pooled Neon connection string                                                            |
| `REALTIME_DATABASE_URL` / `DATABASE_URL_UNPOOLED` | Direct connection for `LISTEN/NOTIFY`                                         |
| `JWT_SECRET`                         | At least 32 characters                                                                   |
| `CLIENT_ORIGIN`                      | `https://agentboard-drab.vercel.app`                                                     |
| `SESSION_TTL_DAYS`                   | Optional; session lifetime in days. Defaults to 7                                      |
| `LOCK_TTL_MINUTES`                   | Optional; defaults to 30                                                                |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | Required for GitHub sign-in; button hidden unless both are set                    |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Required for Google sign-in; button hidden unless both are set                    |
| `OAUTH_CALLBACK_BASE_URL`            | Optional; public API origin for callbacks. Defaults to `CLIENT_ORIGIN`                  |
| `CRON_SECRET`                        | Optional in code, set in production: protects the admin ops endpoints and ops workflows |

Pushes to `main` deploy automatically. Production intentionally has no demo reset endpoint or cron job: `/api/admin/reset-demo` returns `404` in production. Locally, `pnpm --filter server demo:reset` is still available for development and recreates the local sample board.

## Operations: monitoring and backups

Production is covered by three complementary layers:

### Uptime and error monitoring

- `GET /api/health` probes PostgreSQL with `SELECT 1` and returns `200` with `checks.database: "ok"`, or `503` with `checks.database: "error"` when the database is unreachable. It is safe to poll from external monitors.
- Unhandled API errors (HTTP 500) are persisted to the `ErrorEvent` table grouped by a stable fingerprint (volatile ids and numbers normalized; connection strings and bearer tokens redacted). Repeated failures increment `count`, and a resolved error that happens again reopens automatically. Request bodies and headers are never stored.
- Ops endpoints, protected with `Authorization: Bearer $CRON_SECRET`:
  - `GET /api/admin/errors?status=unresolved|resolved|all` — counts and recent error groups, including stack, request method and path.
  - `POST /api/admin/errors/resolve` with `{}` (all unresolved) or `{"id": "<uuid>"}` — mark fixed errors as resolved.
- `.github/workflows/ops-monitor.yml` runs every 10 minutes and on demand. `scripts/ops-monitor.mjs` checks the static web app, `/api/health` and unresolved errors, then opens or updates a single GitHub issue labeled `ops-alert` while something fails and comments/closes it after recovery. A failing check also marks the workflow run as failed so GitHub notifies the repository owner. It requires the `OPS_CRON_SECRET` repository secret (same value as `CRON_SECRET`).
- GitHub delays scheduled runs under load and disables schedules after 60 days without repository activity; for 24/7 paging, point an external monitor (Better Stack, Sentry, etc.) at `/api/health` as well.

### Database backups

- **Neon instant restore (PITR)** is enabled automatically on every Neon plan. Production runs on the Neon **Free** plan (`agentboard-db`, provisioned through the Vercel Marketplace): 6-hour history window capped at 1 GB, plus 1 manual snapshot. Longer windows and scheduled snapshots require upgrading the Neon plan; the history window is configured in Neon Console → Project → Settings → Postgres.
- **Nightly logical backups** complement PITR so a copy lives outside Neon and covers more than 6 hours: `.github/workflows/db-backup.yml` runs daily at 04:23 UTC and on demand, executing `scripts/backup-database.sh`. The script dumps the database with `pg_dump --format=custom`, validates the archive with `pg_restore --list`, uploads it to Neon Object Storage (S3-compatible) bucket `agentboard-backups` under `agentboard/YYYY/MM/agentboard-<timestamp>.dump`, verifies the uploaded size and prunes backups older than 30 days.
- GitHub configuration for the backup workflow: secrets `BACKUP_DATABASE_URL` (direct/unpooled Neon connection string), `BACKUP_S3_ENDPOINT_URL`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_S3_REGION` and optional variable `BACKUP_S3_BUCKET` (defaults to `agentboard-backups`).
- Restore a dump with PostgreSQL 18 client tools: `pg_restore --clean --if-exists --no-owner --dbname "$DATABASE_URL" backup.dump` (or use the `postgres:18-alpine` image if your local tools are older). For point-in-time restore, use Neon Console → Restore / instant restore at the desired timestamp.

## Project structure

```text
agentboard/
├── .github/workflows/
│   ├── ci.yml                  # CI: Postgres 16 service, typecheck, lint, test, build
│   ├── ops-monitor.yml         # Uptime/error monitor every 10 min, opens/closes ops-alert issues
│   └── db-backup.yml           # Nightly pg_dump to Neon Object Storage (30-day retention)
├── .mcp.json                   # Project-scoped Claude Code config for the MCP server
├── AGENTS.md                   # AI agent workflow: track cards via MCP + repo conventions
├── api/server.ts               # Vercel Function entry point (REST + WebSockets)
├── docs/                       # Demo GIF and production screenshots
├── scripts/
│   ├── ops-monitor.mjs         # Zero-dependency production probe + GitHub issue alerting
│   └── backup-database.sh      # pg_dump -> validate -> upload to S3-compatible storage
├── vercel.json                 # Build, function config, rewrites for /api, /mcp and /ws
├── client/                     # React + TypeScript web app (Vite)
│   ├── public/
│   └── src/
│       ├── components/         # Kanban columns, task cards, modals, activity drawer
│       ├── context/            # Auth provider and hook
│       ├── hooks/              # Board realtime WebSocket hook (presence + events)
│       ├── lib/                # API client, types, formatting helpers
│       └── pages/              # Auth, boards dashboard, board view
├── server/                     # Express + TypeScript API and WebSocket hub
│   ├── prisma/
│   │   ├── schema.prisma       # Users, boards, columns, tasks, comments, activity, presence, errors
│   │   ├── migrations/
│   │   ├── seed.ts             # Idempotent local seed
│   │   └── reset-demo.ts       # Local demo reset script
│   ├── src/
│   │   ├── lib/                # Auth, Prisma, access control, leases, realtime, demo data, env
│   │   ├── routes/             # auth, boards, tasks, admin routers
│   │   ├── app.ts              # Express app factory
│   │   ├── prod.ts             # Server factory (REST + /ws) for Vercel and local entry
│   │   └── index.ts            # Long-running HTTP server entry point
│   ├── tests/                  # Vitest + Supertest + ws integration tests
│   └── .env.example
├── mcp/                        # Model Context Protocol server (stdio)
│   ├── src/
│   │   ├── client.ts           # REST client using the agent API token
│   │   ├── server.ts           # Tool definitions and error formatting
│   │   └── index.ts            # Stdio entry point (agentboard-mcp)
│   └── tests/                  # MCP protocol + tool tests
├── package.json                # Workspace scripts
└── pnpm-workspace.yaml
```

## Data model

- **User** — a human (password and/or GitHub/Google OAuth login, with unique nullable `githubId` and `googleId`) or an agent (API token hash). Agents are first-class actors.
- **Board / BoardMember** — boards with owner/member roles; membership gates all access.
- **Column** — ordered with fractional-safe numeric positions.
- **Task** — belongs to a board and column, carries priority, assignee, creator, ordered position and lease fields (`lockedById`, `lockedAt`, `lockExpiresAt`) plus an index on `lockedById`.
- **Comment** — threaded on a task with author and timestamp.
- **ActivityLog** — append-only record of `board.*`, `column.*`, `task.*` and `comment.*` actions with JSON metadata.
- **RealtimePresence** — one row per open WebSocket connection (board, user, optional viewing task, heartbeat) shared by all API instances.
- **ErrorEvent** — unhandled API errors grouped by fingerprint with `count`, first/last seen timestamps and `resolvedAt`, reviewed through the cron-secret admin endpoints and surfaced by the ops monitor.

Task ordering uses a `1000`-point position gap; moves compute a midpoint between neighbours (or take an index on the server) so reordering is a single-row update.

## Roadmap

1. **Week 1 — Solid foundation:** auth, data model, boards and tasks, drag & drop. ✅
2. **Week 2 — Real time:** presence, per-task messaging, locks, activity log. ✅
3. **Week 3 — MCP and delivery:** MCP server, production deploy, tests, CI, English docs, screenshots and demo GIF. ✅
4. **Week 4 — Production auth:** real GitHub and Google OAuth sign-in with verified-email linking, when provider credentials are configured. ✅
5. **Week 5 — Bring your own AI:** hosted MCP endpoint, per-board agent identities with one-time tokens, token rotation/revocation and the Connect AI flow with copy-paste client configs. ✅
6. **Week 6 — Production hardening:** removed demo login from production, protected real accounts from scheduled resets, 7-day persistent sessions and verified sign-out. ✅

## License

[MIT](./LICENSE)
