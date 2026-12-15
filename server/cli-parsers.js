/**
 * Pure parsers for the JSON lines printed by the Claude Code and Codex CLIs. No I/O here, so they
 * can be tested with fixture lines. Each parser takes one decoded JSON object and returns what it
 * means for a chat run: text to show, the final answer, and the session id to resume next time.
 * Unknown shapes return an empty result rather than throwing, because CLI output changes between versions.
 */

/** Claude Code with `claude -p --output-format stream-json --verbose`. */
function parseClaudeLine(obj) {
  const out = {};
  if (!obj || typeof obj !== "object") return out;
  if (obj.session_id) out.sessionId = String(obj.session_id);
  if (obj.type === "assistant" && obj.message && Array.isArray(obj.message.content)) {
    const text = obj.message.content
      .filter((part) => part && part.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("");
    if (text) out.delta = text;
  }
  if (obj.type === "result") {
    if (obj.subtype === "success" && typeof obj.result === "string") out.final = obj.result;
    else out.error = typeof obj.result === "string" ? obj.result : "Claude Code run failed";
  }
  return out;
}

/** Codex with `codex exec --json`. Assistant text arrives as completed agent_message items. */
function parseCodexLine(obj) {
  const out = {};
  if (!obj || typeof obj !== "object") return out;
  if (obj.type === "thread.started" && obj.thread_id) out.sessionId = String(obj.thread_id);
  if (obj.type === "item.completed" && obj.item && obj.item.type === "agent_message" && typeof obj.item.text === "string") {
    out.delta = obj.item.text;
    out.final = obj.item.text;
  }
  if (obj.type === "turn.failed" || obj.type === "error") {
    out.error = typeof obj.message === "string" ? obj.message : (obj.error && obj.error.message) || "Codex run failed";
  }
  return out;
}

/** Parses one stdout line; returns null for a line that is not JSON. */
function parseCliLine(backend, line) {
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  return backend === "claude" ? parseClaudeLine(obj) : parseCodexLine(obj);
}

/** The argument list for one run of each CLI. `resumeId` continues an earlier session when there is one. */
function buildCliArgs(backend, { message, resumeId, cwd }) {
  if (backend === "claude") {
    const args = ["-p", message, "--output-format", "stream-json", "--verbose"];
    if (resumeId) args.push("--resume", resumeId);
    return args;
  }
  if (backend === "codex") {
    if (resumeId) return ["exec", "resume", resumeId, "--json", "--skip-git-repo-check", message];
    return ["exec", "--json", "--skip-git-repo-check", "-C", cwd, message];
  }
  throw new Error(`Unknown backend: ${backend}`);
}

module.exports = { parseClaudeLine, parseCodexLine, parseCliLine, buildCliArgs };
