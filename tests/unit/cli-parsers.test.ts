import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { parseClaudeLine, parseCodexLine, parseCliLine, buildCliArgs } = require("../../server/cli-parsers.js");

describe("Claude Code stream-json lines", () => {
  it("reads the session id from the init line", () => {
    expect(parseClaudeLine({ type: "system", subtype: "init", session_id: "abc" })).toEqual({ sessionId: "abc" });
  });

  it("turns assistant text into a delta", () => {
    const line = { type: "assistant", message: { content: [{ type: "text", text: "Olá" }] }, session_id: "abc" };
    expect(parseClaudeLine(line)).toEqual({ sessionId: "abc", delta: "Olá" });
  });

  it("ignores tool-use blocks in assistant messages", () => {
    const line = { type: "assistant", message: { content: [{ type: "tool_use", name: "Read" }] } };
    expect(parseClaudeLine(line)).toEqual({});
  });

  it("returns the final result on success", () => {
    expect(parseClaudeLine({ type: "result", subtype: "success", result: "pronto", session_id: "abc" })).toEqual({ sessionId: "abc", final: "pronto" });
  });

  it("returns an error on a failed result", () => {
    expect(parseClaudeLine({ type: "result", subtype: "error_max_turns", result: "limite" })).toEqual({ error: "limite" });
  });
});

describe("Codex exec --json lines", () => {
  it("reads the thread id", () => {
    expect(parseCodexLine({ type: "thread.started", thread_id: "t1" })).toEqual({ sessionId: "t1" });
  });

  it("returns completed agent messages as text", () => {
    expect(parseCodexLine({ type: "item.completed", item: { type: "agent_message", text: "feito" } })).toEqual({ delta: "feito", final: "feito" });
  });

  it("ignores command items", () => {
    expect(parseCodexLine({ type: "item.completed", item: { type: "command_execution", command: "ls" } })).toEqual({});
  });

  it("reports a failed turn", () => {
    expect(parseCodexLine({ type: "turn.failed", message: "sem cota" })).toEqual({ error: "sem cota" });
  });
});

describe("parseCliLine", () => {
  it("returns null for a non-JSON line", () => {
    expect(parseCliLine("claude", "Warning: something")).toBeNull();
  });

  it("routes by backend", () => {
    expect(parseCliLine("codex", JSON.stringify({ type: "thread.started", thread_id: "x" }))).toEqual({ sessionId: "x" });
  });
});

describe("buildCliArgs", () => {
  it("runs Claude Code in print mode with stream output", () => {
    expect(buildCliArgs("claude", { message: "oi", cwd: "/w" })).toEqual(["-p", "oi", "--output-format", "stream-json", "--verbose"]);
  });

  it("resumes a Claude Code session by id", () => {
    expect(buildCliArgs("claude", { message: "oi", resumeId: "s1", cwd: "/w" })).toContain("--resume");
  });

  it("runs Codex exec with JSON output in the working folder", () => {
    expect(buildCliArgs("codex", { message: "oi", cwd: "/w" })).toEqual(["exec", "--json", "--skip-git-repo-check", "-C", "/w", "oi"]);
  });

  it("resumes a Codex thread", () => {
    expect(buildCliArgs("codex", { message: "oi", resumeId: "t1", cwd: "/w" })).toEqual(["exec", "resume", "t1", "--json", "--skip-git-repo-check", "oi"]);
  });

  it("refuses an unknown backend", () => {
    expect(() => buildCliArgs("gemini", { message: "oi", cwd: "/w" })).toThrow();
  });
});
