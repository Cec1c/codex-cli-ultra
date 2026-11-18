import assert from "node:assert/strict";
import test from "node:test";
import { launchArguments } from "../../src/launcher/arguments.mjs";

const ultra = { kind: "ultra" };
const windows = { isWindows: true };

test("standalone diagnostics preserve their exact argument shape", () => {
  for (const flag of ["--i18n-self-check", "--version", "-V", "--help", "-h"]) {
    assert.deepEqual(launchArguments(ultra, [flag], windows, {}), [flag]);
  }
});

test("interactive starts, prompts, resume and fork exclude existing daemons", () => {
  for (const args of [[], ["--yolo"], ["resume", "--last"], ["fork", "session"],
    ["-m", "agents", "--yolo"], ["-c", 'model="agents"', "resume", "--last"],
    ["--", "--remote"], ["fix this bug"]]) {
    assert.deepEqual(launchArguments(ultra, args, windows, {}), ["--no-daemon", ...args]);
  }
});

test("explicit targets and commands requiring daemon access remain usable", () => {
  for (const args of [["agents"], ["queue", "--thread", "abc"], ["app-server", "daemon", "stop"],
    ["remote-control", "status"], ["features", "list"], ["exec", "hello"],
    ["git-credential", "get"], ["migrate-nfs-db"],
    ["-c", "model=x", "agents"], ["--remote", "unix://", "resume", "--last"],
    ["resume", "--remote=unix://", "--last"], ["resume", "--no-daemon", "--last"]]) {
    assert.deepEqual(launchArguments(ultra, args, windows, {}), args);
  }
  const args = ["--yolo"];
  assert.deepEqual(launchArguments(ultra, args, windows, { CODEX_CCU_USE_DAEMON: "1" }), args);
  assert.deepEqual(launchArguments({ kind: "official" }, args, windows, {}), args);
  assert.deepEqual(launchArguments(ultra, args, { isWindows: false }, {}), args);
});
