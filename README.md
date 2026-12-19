# AgentBoard

**A real-time Kanban board where humans and AI agents coordinate work without stepping on each other.**

AgentBoard is a full-stack portfolio project that explores a simple question: what does a task board look like when some of its users are AI agents? People and agents share the same boards, claim tasks through leases (locks), see each other's presence live, and leave an auditable trail of who did what and when. An included [MCP](https://modelcontextprotocol.io) server exposes the board as tools so agents like Claude Code can use it directly.

> **Status:** active development. Authentication, boards, columns, tasks with drag & drop, comments, assignments, an activity log, atomic task leases (locks), real-time presence, task messages and live board sync over WebSockets, and the MCP server are implemented and covered by tests. The production deploy is next. A live demo URL will be added here once deployed.

## Why this project

Most portfolio boards stop at CRUD. AgentBoard focuses on coordination:

- **Presence** — who is online and which task they are looking at, over WebSockets.
- **Locks (leases)** — claiming a task is atomic. If someone else (human or agent) already holds it, you get a clear conflict instead of a collision. Leases expire automatically so abandoned work never stays blocked.
- **Task memory** — an append-only activity log answers "who did what, and when?".
- **MCP server** — agents can `list_active_work`, `claim_task`, `release_task` and `send_message` from Claude Code or any MCP client, without a browser.

## Features

- [x] Monorepo scaffold (React + TypeScript client, Node + TypeScript API, TypeScript MCP server)
- [x] Email/password authentication with httpOnly session cookies
- [x] Agent API token authentication at the auth layer (ready for MCP)
- [x] Boards and columns
- [x] Tasks with drag & drop, priorities, descriptions and assignments
- [x] Task comments
- [x] Activity log (recorded on every mutation, exposed via API and UI drawer)
- [x] Task locks: atomic claims, 409 conflicts with the current holder, lease renewal, release, TTL and automatic expiry
- [x] Lock-aware UI: claim/release from the task modal, read-only state for tasks claimed by someone else, drag disabled on foreign leases
- [x] Real-time presence over WebSockets: who is online on a board and which task each person (or agent) is viewing
- [x] Live board sync: tasks, moves, columns, edits, leases and comments update in every open tab instantly
- [x] Per-task messaging: comments are delivered live to everyone with the task open
- [x] MCP server over stdio (`list_active_work`, `claim_task`, `release_task`, `send_message`) with a project-scoped Claude Code config
- [ ] Demo user with periodic data reset in production
- [ ] Production deploy and demo GIF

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
| Deploy     | Vercel Functions (Express + WebSockets) and Neon Postgres — planned |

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
- API health check: <http://localhost:4000/api/health> (Vite proxies `/api` to the API in development)

The seed creates a demo account with a sample board, two members (a human and an AI agent) and a few tasks:

| Email                  | Password    | Role      |
| ---------------------- | ----------- | --------- |
| `demo@agentboard.dev`  | `demo12345` | Human     |
| `agent@agentboard.dev` | —           | AI agent  |

The seeded agent has an API token for local development: `agentboard-demo-agent-token` (override with `DEMO_AGENT_TOKEN` when seeding; only the SHA-256 hash is stored). Use it as `Authorization: Bearer <token>`.

### Scripts

| Command                          | Description                                |
| -------------------------------- | ------------------------------------------ |
| `pnpm dev`                       | Run client and server in watch mode        |
| `pnpm build`                     | Build client, server and MCP server        |
| `pnpm typecheck`                 | Type-check every workspace                 |
| `pnpm lint`                      | Lint every workspace                       |
| `pnpm test`                      | Run the API, WebSocket and MCP tests       |
| `pnpm --filter @agentboard/mcp build` | Compile the MCP server to `mcp/dist`  |
| `pnpm --filter @agentboard/mcp start` | Run the compiled MCP server over stdio |
| `pnpm --filter server db:migrate`| Create/apply migrations in development     |
| `pnpm --filter server db:deploy` | Apply existing migrations                  |
| `pnpm --filter server db:seed`   | Seed the demo board                        |
| `pnpm --filter server db:studio` | Open Prisma Studio                         |

### Tests

The integration tests run against a real PostgreSQL database named `agentboard_test`. By default its URL is derived from `DATABASE_URL` in `server/.env` with the database name replaced by `agentboard_test` (override with `TEST_DATABASE_URL`).

```bash
docker exec agentboard-db createdb -U agentboard agentboard_test
pnpm test
```

Server tests cover authentication, boards, tasks, leases and the WebSocket hub against `agentboard_test`. The MCP package tests the tools and the REST client in memory with the official MCP client (`InMemoryTransport`) and a fake API, so they need no database.

## API overview

All endpoints are prefixed with `/api`. Authentication uses the `agentboard_session` httpOnly cookie or an `Authorization: Bearer <token>` header (agent API tokens).

| Method   | Path                                    | Description                              |
| -------- | --------------------------------------- | ---------------------------------------- |
| `GET`    | `/health`                               | Health check                             |
| `POST`   | `/auth/register`                        | Create a human account and sign in       |
| `POST`   | `/auth/login`                           | Sign in                                  |
| `POST`   | `/auth/logout`                          | Sign out                                 |
| `GET`    | `/auth/me`                              | Current user or `null`                   |
| `GET`    | `/boards`                               | Boards the current user belongs to       |
| `POST`   | `/boards`                               | Create a board with default columns      |
| `GET`    | `/boards/:id`                           | Board detail with columns, tasks, members |
| `PATCH`  | `/boards/:id`                           | Rename / edit description                |
| `DELETE` | `/boards/:id`                           | Delete a board (owner only)              |
| `POST`   | `/boards/:id/columns`                   | Add a column                             |
| `PATCH`  | `/boards/:id/columns/:columnId`         | Rename a column                          |
| `DELETE` | `/boards/:id/columns/:columnId`         | Delete a column and its tasks            |
| `POST`   | `/boards/:id/tasks`                     | Create a task                            |
| `GET`    | `/boards/:id/activity`                  | Recent activity for the board            |
| `GET`    | `/tasks/:id`                            | Task detail with comments                |
| `PATCH`  | `/tasks/:id`                            | Update title, description, priority, assignee |
| `DELETE` | `/tasks/:id`                            | Delete a task                            |
| `POST`   | `/tasks/:id/move`                       | Move/reorder a task (`columnId`, `index`) |
| `POST`   | `/tasks/:id/claim`                      | Atomically claim / renew a task lease    |
| `POST`   | `/tasks/:id/release`                    | Release your lease (or clear an expired one) |
| `POST`   | `/tasks/:id/comments`                   | Add a comment                            |

Access is membership-based: users only see boards they belong to, and non-members receive `404` so board ids cannot be probed.

### Realtime protocol (`/ws`)

The API exposes a WebSocket endpoint at `/ws` on the same port. Browsers authenticate with the `agentboard_session` cookie sent on the upgrade request; non-browser clients can pass an agent API token as `Authorization: Bearer <token>` or `?token=<token>`. Unauthenticated upgrades are rejected with `401`.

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

`@agentboard/mcp` is a stdio [Model Context Protocol](https://modelcontextprotocol.io) server that lets AI agents work the board like any other member. It authenticates with an agent API token (`Authorization: Bearer <token>`) and calls the same REST API humans use, so leases and activity records are identical and every action shows up live in open browser tabs.

Build it first (or run `pnpm build` at the root):

```bash
pnpm --filter @agentboard/mcp build
```

Configure it with two environment variables:

| Variable               | Required | Description                                              |
| ---------------------- | -------- | -------------------------------------------------------- |
| `AGENTBOARD_API_URL`   | No       | API base URL. Defaults to `http://localhost:4000`.       |
| `AGENTBOARD_API_TOKEN` | Yes      | API token of an agent user that is a member of the board |

### Tools

| Tool              | What it does                                                                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_active_work` | Lists tasks across the agent's boards, split into **active leases** (holder, whether it is you, expiry) and **open tasks** (including leases that already expired). Optional filters: `boardId`, `includeOpen`. |
| `claim_task`      | Atomically claims a task lease (or renews your own). On conflict it returns an MCP error explaining who holds the lease and when it expires.            |
| `release_task`    | Releases your lease so a human or another agent can claim the task. Releasing an unclaimed task is a no-op; a foreign lease returns `TASK_LOCKED`.     |
| `send_message`    | Posts a comment on a task; it is persisted and delivered instantly over WebSockets to everyone with the task open. Allowed even when someone else holds the lease. |

Errors are returned as tool results with `isError: true` and a readable message, so the agent can recover (for example, pick another open task when a lease is held).

### Connect it to Claude Code

A project-scoped [`.mcp.json`](./.mcp.json) is committed at the repository root. It runs `mcp/dist/index.js` through `${CLAUDE_PROJECT_DIR}` and falls back to the local API URL and demo agent token, so after building the MCP package you only need to open Claude Code in the repository and approve the `agentboard` server when prompted (or check it with `/mcp`). To use another API or token, export `AGENTBOARD_API_URL` / `AGENTBOARD_API_TOKEN` before starting Claude Code.

To register it from the CLI instead:

```bash
claude mcp add agentboard \
  --env AGENTBOARD_API_URL=http://localhost:4000 \
  --env AGENTBOARD_API_TOKEN=agentboard-demo-agent-token \
  -- node "$(pwd)/mcp/dist/index.js"
```

Then ask Claude Code something like:

> Check the AgentBoard board, claim the next unclaimed task, tell me what you are working on, and release it when done.

Claude can then call `list_active_work`, `claim_task`, `send_message` and `release_task` directly, while anyone watching the board sees the agent's lease and messages appear in real time.

You can also use the server from any MCP client, or smoke-test it with the MCP Inspector:

```bash
AGENTBOARD_API_TOKEN=agentboard-demo-agent-token \
  npx @modelcontextprotocol/inspector node mcp/dist/index.js
```

## Project structure

```text
agentboard/
├── .mcp.json                   # Project-scoped Claude Code config for the MCP server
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
│   │   ├── schema.prisma       # Users, boards, columns, tasks, comments, activity
│   │   ├── migrations/
│   │   └── seed.ts
│   ├── src/
│   │   ├── lib/                # Auth, Prisma client, access control, leases, realtime, validation
│   │   ├── routes/             # auth, boards, tasks routers
│   │   ├── app.ts              # Express app factory
│   │   └── index.ts            # HTTP server entry point (attaches `/ws`)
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

- **User** — a human (password login) or an agent (API token hash). Agents are first-class actors.
- **Board / BoardMember** — boards with owner/member roles; membership gates all access.
- **Column** — ordered with fractional-safe numeric positions.
- **Task** — belongs to a board and column, carries priority, assignee, creator, ordered position and lease fields (`lockedById`, `lockedAt`, `lockExpiresAt`) plus an index on `lockedById`.
- **Comment** — threaded on a task with author and timestamp.
- **ActivityLog** — append-only record of `board.*`, `column.*`, `task.*` and `comment.*` actions with JSON metadata.

Task ordering uses a `1000`-point position gap; moves compute a midpoint between neighbours (or take an index on the server) so reordering is a single-row update.

## Roadmap

1. **Week 1 — Solid foundation:** auth, data model, boards and tasks, drag & drop. ✅
2. **Week 2 — Real time:** presence, per-task messaging, locks, activity log. ✅
3. **Week 3 — MCP and delivery:** MCP server ✅, production deploy, demo user, tests, English docs and demo GIF. In progress.

## License

[MIT](./LICENSE)
