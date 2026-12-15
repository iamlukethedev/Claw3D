/**
 * Claw3D adapter for the Claude Code and Codex CLIs. It serves the same WebSocket protocol the
 * Hermes adapter does, so the frontend connects to it like any other backend. Each chat message
 * runs one CLI process and streams its output back as chat events.
 *
 *   node server/cli-gateway-adapter.js --backend claude   (default port 18790)
 *   node server/cli-gateway-adapter.js --backend codex    (default port 18791)
 *
 * Environment: CLI_ADAPTER_PORT, CLI_WORKDIR (the folder the CLI works in; default: this folder's parent).
 * It runs the CLI the user already has installed and signed in to. It never stores credentials.
 */
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const { WebSocketServer } = require("ws");
const { parseCliLine, buildCliArgs } = require("./cli-parsers");

const BACKEND = (() => {
  const i = process.argv.indexOf("--backend");
  const value = i >= 0 ? process.argv[i + 1] : process.env.CLI_BACKEND || "claude";
  if (value !== "claude" && value !== "codex") {
    console.error(`[cli-adapter] Unknown backend "${value}". Use claude or codex.`);
    process.exit(1);
  }
  return value;
})();

const DEFAULT_PORT = BACKEND === "codex" ? 18791 : 18790;
const PORT = parseInt(process.env.CLI_ADAPTER_PORT || String(DEFAULT_PORT), 10);
const WORKDIR = process.env.CLI_WORKDIR || path.resolve(__dirname, "..");
const AGENT_ID = BACKEND;
const AGENT_NAME = BACKEND === "claude" ? "Claude Code" : "Codex";
const MAIN_KEY = "main";
const SESSION_KEY = `agent:${AGENT_ID}:${MAIN_KEY}`;

/** Per session: the CLI's own session id (to resume). */
const sessions = new Map();
/** Running CLI processes by run id. */
const runs = new Map();

function randomId() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function sanitize(value) {
  return String(value || "").replace(/(api[_-]?key|token|secret)=\S+/gi, "$1=[redacted]").slice(0, 2000);
}

function resOk(id, payload) {
  return { type: "res", id, ok: true, payload: payload ?? {} };
}

function resErr(id, code, message) {
  return { type: "res", id, ok: false, error: { code, message } };
}

/** Starts one CLI run and streams its events. Returns the run id. */
function startRun({ sessionKey, message, runId, sendEvent }) {
  const session = sessions.get(sessionKey) || {};
  const args = buildCliArgs(BACKEND, { message, resumeId: session.cliSessionId, cwd: WORKDIR });
  const child = spawn(BACKEND === "claude" ? "claude" : "codex", args, {
    cwd: WORKDIR,
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env,
  });
  let seq = 0;
  let finalText = "";
  let errorText = "";
  let aborted = false;
  let buffer = "";
  runs.set(runId, { child, sessionKey, abort: () => { aborted = true; child.kill("SIGTERM"); } });

  const emit = (state, extra) => {
    sendEvent({ type: "event", event: "chat", seq: seq++, payload: { runId, sessionKey, state, ...extra } });
  };

  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      const parsed = parseCliLine(BACKEND, line);
      if (!parsed) continue;
      if (parsed.sessionId) sessions.set(sessionKey, { ...(sessions.get(sessionKey) || {}), cliSessionId: parsed.sessionId });
      if (parsed.delta && !aborted) emit("delta", { message: { role: "assistant", content: parsed.delta } });
      if (parsed.final !== undefined) finalText = parsed.final;
      if (parsed.error) errorText = parsed.error;
    }
  });

  child.stderr.on("data", (chunk) => {
    const text = sanitize(chunk.toString("utf8")).trim();
    if (text) console.error(`[cli-adapter:${BACKEND}] ${text}`);
  });

  child.on("error", (err) => {
    runs.delete(runId);
    emit("error", { errorMessage: `${AGENT_NAME} não pôde ser iniciado: ${sanitize(err.message)}` });
  });

  child.on("close", (code) => {
    runs.delete(runId);
    if (aborted) return emit("aborted", {});
    if (code === 0 && !errorText) {
      emit("final", { stopReason: "end_turn", message: { role: "assistant", content: finalText } });
      sendEvent({
        type: "event", event: "presence", seq: seq++,
        payload: { sessions: { recent: [{ key: sessionKey, updatedAt: Date.now() }], byAgent: [{ agentId: AGENT_ID, recent: [{ key: sessionKey, updatedAt: Date.now() }] }] } },
      });
    } else {
      emit("error", { errorMessage: sanitize(errorText) || `${AGENT_NAME} terminou com código ${code}` });
    }
  });
  return runId;
}

async function handleMethod(method, params, id, sendEvent) {
  const p = params || {};
  switch (method) {
    case "agents.list":
      return resOk(id, {
        defaultId: AGENT_ID, mainKey: MAIN_KEY,
        agents: [{ id: AGENT_ID, name: AGENT_NAME, workspace: WORKDIR, identity: { name: AGENT_NAME, emoji: "🤖" }, role: "worker" }],
      });
    case "chat.send": {
      const sessionKey = typeof p.sessionKey === "string" ? p.sessionKey : SESSION_KEY;
      const message = String(p.message || "").trim();
      const runId = typeof p.idempotencyKey === "string" && p.idempotencyKey ? p.idempotencyKey : randomId();
      if (!message) return resOk(id, { status: "no-op", runId });
      if (runs.size > 0) return resErr(id, "busy", `${AGENT_NAME} já está respondendo. Espere ou cancele.`);
      startRun({ sessionKey, message, runId, sendEvent });
      return resOk(id, { status: "started", runId });
    }
    case "chat.abort": {
      const run = runs.get(p.runId);
      if (run) run.abort();
      return resOk(id, { status: run ? "aborted" : "not-found" });
    }
    case "chat.history":
      return resOk(id, { messages: [] });
    case "sessions.list":
      return resOk(id, { sessions: [{ key: SESSION_KEY, agentId: AGENT_ID, updatedAt: Date.now() }] });
    case "models.list":
      return resOk(id, { models: [] });
    case "status":
      return resOk(id, { health: { agents: [{ agentId: AGENT_ID, name: AGENT_NAME }], defaultAgentId: AGENT_ID } });
    default:
      return resErr(id, "not_supported", `${AGENT_NAME} adapter does not support ${method} yet.`);
  }
}

const httpServer = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end(`${AGENT_NAME} gateway adapter – OK\n`);
});
const wss = new WebSocketServer({ server: httpServer });

wss.on("connection", (ws) => {
  let connected = false;
  let globalSeq = 0;
  const send = (frame) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame));
  };
  const sendEvent = (frame) => {
    if (frame.type === "event" && typeof frame.seq !== "number") frame.seq = globalSeq++;
    send(frame);
  };
  send({ type: "event", event: "connect.challenge", payload: { nonce: randomId() } });

  ws.on("message", async (raw) => {
    let frame;
    try { frame = JSON.parse(raw.toString("utf8")); } catch { return; }
    if (!frame || frame.type !== "req" || typeof frame.id !== "string" || typeof frame.method !== "string") return;
    if (frame.method === "connect") {
      connected = true;
      send({
        type: "res", id: frame.id, ok: true,
        payload: {
          type: "hello-ok", protocol: 3, adapterType: BACKEND,
          features: { methods: ["agents.list", "chat.send", "chat.abort", "chat.history", "sessions.list", "models.list", "status"], events: ["chat", "presence"] },
          snapshot: { health: { agents: [{ agentId: AGENT_ID, name: AGENT_NAME, isDefault: true }], defaultAgentId: AGENT_ID }, sessionDefaults: { mainKey: MAIN_KEY } },
          auth: { role: "operator", scopes: ["operator.admin"] },
          policy: { tickIntervalMs: 30000 },
        },
      });
      return;
    }
    if (!connected) return send(resErr(frame.id, "not_connected", "Send connect first."));
    try {
      send(await handleMethod(frame.method, frame.params, frame.id, sendEvent));
    } catch (err) {
      send(resErr(frame.id, "internal_error", sanitize(err && err.message)));
    }
  });
});

httpServer.listen(PORT, "127.0.0.1", () => {
  console.log(`\n[cli-adapter] ✓ ${AGENT_NAME} listening on ws://localhost:${PORT}`);
  console.log(`[cli-adapter] ✓ Working folder: ${WORKDIR}`);
  console.log(`[cli-adapter] Open Claw3D → ws://localhost:${PORT}\n`);
});
httpServer.on("error", (err) => {
  console.error(err.code === "EADDRINUSE" ? `[cli-adapter] Port ${PORT} in use. Set CLI_ADAPTER_PORT.` : `[cli-adapter] ${sanitize(err.message)}`);
  process.exit(1);
});
