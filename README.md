# AgentBoard

**A real-time Kanban board where humans and AI agents coordinate work without stepping on each other.**

AgentBoard is a full-stack portfolio project that explores a simple question: what does a task board look like when some of its users are AI agents? People and agents share the same boards, claim tasks through leases (locks), see each other's presence live, and leave an auditable trail of who did what and when. An included [MCP](https://modelcontextprotocol.io) server will expose the board as tools so agents like Claude Code can use it directly.

> **Status:** active development. Authentication, boards, columns, tasks with drag & drop, comments, assignments, an activity log and atomic task leases (locks) are implemented and covered by API tests. Real-time presence, the MCP server and the production deploy are next. A live demo URL will be added here once deployed.

## Why this project

Most portfolio boards stop at CRUD. AgentBoard focuses on coordination:

- **Presence** — who is online and which task they are looking at, over WebSockets.
- **Locks (leases)** — claiming a task is atomic. If someone else (human or agent) already holds it, you get a clear conflict instead of a collision. Leases expire automatically so abandoned work never stays blocked.
- **Task memory** — an append-only activity log answers "who did what, and when?".
- **MCP server** — agents can `claim_task`, `release_task`, `send_message` and `list_active_work` without a browser.

## Features

- [x] Monorepo scaffold (React + TypeScript client, Node + TypeScript API)
- [x] Email/password authentication with httpOnly session cookies
- [x] Agent API token authentication at the auth layer (ready for MCP)
- [x] Boards and columns
- [x] Tasks with drag & drop, priorities, descriptions and assignments
- [x] Task comments
- [x] Activity log (recorded on every mutation, exposed via API and UI drawer)
- [x] Task locks: atomic claims, 409 conflicts with the current holder, lease renewal, release, TTL and automatic expiry
- [x] Lock-aware UI: claim/release from the task modal, read-only state for tasks claimed by someone else, drag disabled on foreign leases
- [ ] Real-time presence and per-task messaging (WebSockets)
- [ ] MCP server connected to a real agent
- [ ] Demo user with periodic data reset in production
- [ ] Production deploy and demo GIF

## Tech stack

| Layer      | Choice                                                          |
| ---------- | --------------------------------------------------------------- |
| Frontend   | React 19, TypeScript, Vite, React Router, dnd-kit               |
| Backend    | Node.js, TypeScript, Express 5                                  |
| Database   | PostgreSQL 16 with Prisma 7 (`prisma-client` + `@prisma/adapter-pg`) |
| Auth       | httpOnly JWT session cookie (`jose`) and bcrypt password hashes |
| Realtime   | WebSockets (planned)                                            |
| Agent tool | Model Context Protocol server (planned)                         |
| Tests      | Vitest + Supertest against a real PostgreSQL test database      |
| Deploy     | Railway/Render (API + WebSockets) and Neon/Supabase (DB) — planned |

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
| `pnpm build`                     | Build client and server for production     |
| `pnpm typecheck`                 | Type-check every workspace                 |
| `pnpm lint`                      | Lint every workspace                       |
| `pnpm test`                      | Run the API integration tests              |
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

### Task leases in practice

- Claiming runs a single conditional `UPDATE ... WHERE locked_by IS NULL OR lock_expires_at <= now() OR locked_by = me`. Exactly one concurrent caller wins; everyone else gets `409 TASK_LOCKED` with the current holder in `error.details`.
- Claiming again renews the lease. Leases last `LOCK_TTL_MINUTES` (default 30) and expire automatically, so abandoned work never stays blocked.
- While someone else holds an active lease, edits, moves and deletes are rejected with `409 TASK_LOCKED`. Reading the task and commenting are still allowed, so the other actor can coordinate.
- Deleting a column that contains a task leased by someone else is rejected for the same reason.

## Project structure

```text
agentboard/
├── client/                     # React + TypeScript web app (Vite)
│   ├── public/
│   └── src/
│       ├── components/         # Kanban columns, task cards, modals, activity drawer
│       ├── context/            # Auth provider and hook
│       ├── lib/                # API client, types, formatting helpers
│       └── pages/              # Auth, boards dashboard, board view
├── server/                     # Express + TypeScript API
│   ├── prisma/
│   │   ├── schema.prisma       # Users, boards, columns, tasks, comments, activity
│   │   ├── migrations/
│   │   └── seed.ts
│   ├── src/
│   │   ├── lib/                # Auth, Prisma client, access control, validation
│   │   ├── routes/             # auth, boards, tasks routers
│   │   ├── app.ts              # Express app factory
│   │   └── index.ts            # Server entry point
│   ├── tests/                  # Vitest + Supertest integration tests
│   └── .env.example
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

1. **Week 1 — Solid foundation:** auth, data model, boards and tasks, drag & drop, first deploy.
2. **Week 2 — Real time:** presence, per-task messaging, locks, activity log.
3. **Week 3 — MCP and delivery:** MCP server, production deploy, demo user, tests, English docs and demo GIF.

## License

[MIT](./LICENSE)
