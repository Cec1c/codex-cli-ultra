import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { dynamicKeys } from "../scripts/runtime-keys.mjs";
import { validateLanguagePack } from "../src/language/validate.mjs";

test("audit follows canonical status item names and feature-gated keymap actions", () => {
  assert.deepEqual([...dynamicKeys("bottom_pane/status_line_setup.rs", [
    'pub(crate) enum StatusLineItem {',
    '    #[strum(to_string = "model", serialize = "model-name")]',
    '    ModelName,',
    '    EstimatedThreadCost,',
    '}',
    'picker_items("status-line-item")'
  ].join("\n"))], [
    "status-line-item-model-name", "status-line-item-model-description",
    "status-line-item-estimated-thread-cost-name", "status-line-item-estimated-thread-cost-description"
  ]);
  assert.deepEqual([...dynamicKeys("keymap_setup/actions.rs", [
    "define_keymap_actions! {",
    '    agents "Agents" {',
    '        new_worktree [Workspace] => "Create a worktree.",',
    '    }',
    '}'
  ].join("\n"))], [
    "keymap-context-agents-label", "keymap-action-new-worktree-label",
    "keymap-action-agents-new-worktree-description"
  ]);
});

test("0.177.3 source catalog formats translated labels, arguments and picker descriptions", async () => {
  const { messages } = await validateLanguagePack({
    packRoot: resolve("packages/languages/zh-CN"),
    templatePath: resolve("templates/languages/messages.en-US.ftl"),
    catalogPath: resolve("research/codex-0.177.3/tui-messages.jsonl")
  });
  assert.equal(Object.keys(messages).length, 224);
  assert.equal(messages["tui.model-picker-accepted"], "后续轮次将使用 gpt-6.3-astra · xhigh");
  assert.equal(messages["tui.reasoning-description-persistent"], "持续推进耗时较长的任务");
  assert.equal(messages["tui.keymap-action-new-worktree-label"], "新建工作树");
  assert.equal(messages["tui.status-line-item-hostname-name"], "主机名");
});

test("runtime localization audit catches missing keys after source files move", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ccu-runtime-i18n-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "codex-rs/tui/src/new_surface");
  await mkdir(source, { recursive: true });
  await writeFile(join(source, "view.rs"), `
    crate::i18n::tr!("ccu-welcome-back", "Welcome back!");
    keymap_text_with_args("new-surface-not-translated", &[], || "New".into());
    #[cfg(test)] mod tests { fn example() { text("test-key-only", "test"); } }
  `);
  const run = () => spawnSync(process.execPath, [resolve("scripts/audit-runtime-i18n.mjs"), root], { encoding: "utf8" });
  const missing = run();
  assert.equal(missing.status, 1, missing.stderr);
  assert.deepEqual(JSON.parse(missing.stdout).missing, [{ id: "new-surface-not-translated", file: "new_surface/view.rs" }]);
  await writeFile(join(source, "view.rs"), `crate::i18n::tr!("ccu-welcome-back", "Welcome back!");`);
  await writeFile(join(source, "view_tests.rs"), `text("test-key-only", "test");`);
  const covered = run();
  assert.equal(covered.status, 0, covered.stderr);
  assert.deepEqual(JSON.parse(covered.stdout).missing, []);
});
