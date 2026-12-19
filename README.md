# AgentBoard

**A real-time Kanban board where humans and AI agents coordinate work without stepping on each other.**

AgentBoard is a full-stack portfolio project that explores a simple question: what does a task board look like when some of its users are AI agents? People and agents share the same boards, claim tasks through leases (locks), see each other's presence live, and leave an auditable trail of who did what and when. An included [MCP](https://modelcontextprotocol.io) server exposes the board as tools so agents like Claude Code can use it directly.

> **Status:** early development. The monorepo, API shell and web shell are in place; product features are being built in the open. A live demo URL will be added here once deployed.

## Why this project

Most portfolio boards stop at CRUD. AgentBoard focuses on coordination:

- **Presence** — who is online and which task they are looking at, over WebSockets.
- **Locks (leases)** — claiming a task is atomic. If someone else (human or agent) already holds it, you get a clear conflict instead of a collision. Leases expire automatically so abandoned work never stays blocked.
- **Task memory** — an append-only activity log answers "who did what, and when?".
- **MCP server** — agents can `claim_task`, `release_task`, `send_message` and `list_active_work` without a browser.

## Planned features

- [x] Monorepo scaffold (React + TypeScript client, Node + TypeScript API)
- [ ] Email/password authentication with sessions
- [ ] Boards and columns
- [ ] Tasks with drag & drop
- [ ] Task comments and assignments
- [ ] Real-time presence and per-task messaging (WebSockets)
- [ ] Task locks with atomic claims, TTL and automatic expiry
- [ ] Activity log / task memory
- [ ] MCP server connected to a real agent
- [ ] Demo user with periodic data reset
- [ ] Automated tests and end-to-end deploy

## Tech stack

| Layer      | Choice                                                  |
| ---------- | ------------------------------------------------------- |
| Frontend   | React, TypeScript, Vite                                 |
| Backend    | Node.js, TypeScript, Express                           |
| Database   | PostgreSQL with Prisma (planned)                        |
| Realtime   | WebSockets (planned)                                    |
| Agent tool | Model Context Protocol server (planned)                 |
| Deploy     | Railway/Render (API + WebSockets) and Neon/Supabase (DB) — planned |

## Getting started

### Prerequisites

- Node.js 22+
- pnpm 12+
- PostgreSQL (only needed once the database layer lands)

### Install and run

```bash
git clone https://github.com/Alex-20KD/agentboard.git
cd agentboard
pnpm install
```

Create the server environment file:

```bash
cp server/.env.example server/.env
```

Start both apps in development:

```bash
pnpm dev
```

- Web app: <http://localhost:5173>
- API health check: <http://localhost:4000/api/health> (the Vite dev server proxies `/api` to the API)

### Scripts

| Command          | Description                              |
| ---------------- | ---------------------------------------- |
| `pnpm dev`       | Run client and server in watch mode      |
| `pnpm build`     | Build client and server for production   |
| `pnpm typecheck` | Type-check every workspace               |
| `pnpm lint`      | Lint every workspace                     |

## Project structure

```text
agentboard/
├── client/              # React + TypeScript web app (Vite)
│   └── src/
├── server/              # Express + TypeScript API
│   ├── src/
│   │   ├── app.ts       # Express app factory
│   │   └── index.ts     # Server entry point
│   └── .env.example
├── package.json         # Workspace scripts
└── pnpm-workspace.yaml
```

## Roadmap

1. **Week 1 — Solid foundation:** auth, data model, boards and tasks, drag & drop, first deploy.
2. **Week 2 — Real time:** presence, per-task messaging, locks, activity log.
3. **Week 3 — MCP and delivery:** MCP server, production deploy, demo user, tests, English docs and demo GIF.

## License

[MIT](./LICENSE)
