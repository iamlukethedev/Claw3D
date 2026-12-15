# Claude Code and Codex adapters

Claw3D can drive the Claude Code and Codex CLIs that are already installed and signed in on your
computer. The adapter is a small local server that speaks the same WebSocket protocol as the Hermes
adapter. The frontend connects to it like any other backend.

```text
Browser UI <-> Claw3D runtime <-> CLI adapter <-> claude -p  (or codex exec)
```

Each chat message runs one CLI process. Its JSON output is streamed back as chat events. The adapter
does not store credentials: the CLI uses the login you already made.

## Requirements

- Node.js 20 or newer.
- `claude` on your PATH (Claude Code 2.x), signed in with `claude auth login`.
- `codex` on your PATH (Codex CLI 0.1xx or newer), signed in with `codex login`.

## Start the adapters

In separate terminals, from the Claw3D folder:

```bash
npm run claude-adapter
```

```bash
npm run codex-adapter
```

- Claude Code listens on `ws://localhost:18790`.
- Codex listens on `ws://localhost:18791`.

Then start the frontend with `npm run dev`, open the connect screen, and choose
**Claude Code backend** or **Codex backend**.

## Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `CLI_ADAPTER_PORT` | `18790` | Port the adapter listens on. Use `18791` for Codex. |
| `CLI_WORKDIR` | the Claw3D folder | The folder the CLI works in. |

The adapter runs one chat at a time per process. A second message while a run is going is refused
until the first one ends or is cancelled.

## What it supports

`agents.list`, `chat.send` (streamed), `chat.abort`, `chat.history`, `sessions.list`, `models.list`
and `status`. Other methods of the Hermes adapter (cron, team management, file editing) are not
implemented for these backends yet.

## Tests

The parsers that read the CLI output are pure functions with fixture-based tests:

```bash
npx vitest run tests/unit/cli-parsers.test.ts
```

The tests do not call the CLIs, so they use no quota and need no login.
