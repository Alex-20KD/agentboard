# Agent instructions

## Track work on AgentBoard

When the AgentBoard MCP server is available and a human asks you to change, fix, review or build
something in this project, keep the project board in sync:

1. Call `list_boards` when you do not know the board; normally it is the board named
   **AgentBoard**. If several boards could match and none is clearly the project, ask before
   creating a card.
2. As soon as the request arrives, create the card in **To do** with
   `track_task({ title, description, priority })`. Use a short, concrete title in the board's
   language (the main board uses Spanish) and one card per request. Do not create cards for
   greetings, quick questions or pure conversation.
3. Before editing files or running long commands, move it to **In progress** with
   `track_task({ taskId, column: "In progress" })`. Claim the lease with `claim_task` if other
   people or agents may be editing the same card.
4. After the change is verified (tests, build, deploy when applicable), move it to **Done** with
   `track_task({ taskId, column: "Done", message: "Summary, commit, deploy and verification" })`.
   If work is blocked or partially done, keep it **In progress** and explain why with
   `send_message`.

Reuse the returned `taskId` for later calls. `track_task` also matches an existing card by title
(case-insensitive, whitespace-normalized) on the same board, so repeating a title updates/moves the
card instead of duplicating it.

## Repository conventions

- pnpm workspace with three packages: `client` (React + Vite), `server` (Express + Prisma +
  WebSockets) and `mcp` (stdio server + shared MCP tool definitions).
- Shared task create/update/move logic lives in `server/src/lib/task-actions.ts` so REST and the
  hosted `/mcp` endpoint stay identical (permissions, leases, activity, realtime).
- Before considering work finished run `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build`.
  `pnpm test` needs PostgreSQL (`docker start agentboard-db`; test database `agentboard_test`).
- Additive Prisma migrations only for production; never commit `.env.local`, tokens or secrets.
- Keep `README.md` tool docs and test counts in sync when adding MCP tools or tests.
