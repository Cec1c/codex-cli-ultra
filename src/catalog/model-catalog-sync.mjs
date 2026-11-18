import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { resolveInstallRoot } from "../config/constants.mjs";
import { resolveCodexHome } from "../content/sync.mjs";
import { createNetworkClient } from "../network/client.mjs";
import { compareStableVersions } from "../release/github-version.mjs";
import { readSettings } from "../settings/store.mjs";
import { readState } from "../state/store.mjs";

export function updateModelConfig(bytes, updates) {
  const source = bytes.toString("utf8");
  if (!Buffer.from(source).equals(bytes)) throw new Error("config.toml must be UTF-8");
  // Mask strings/comments so table-like text inside notify or multiline strings is ignored.
  const masked = source.replace(/"""(?:\\[\s\S]|(?!""")[\s\S])*"""|'''[\s\S]*?'''|"(?:\\[^\r\n]|[^"\\\r\n])*"|'[^'\r\n]*'|#[^\r\n]*/g,
    (text) => text.replace(/[^\r\n]/g, " "));
  const boundary = masked.search(/^[ \t]*\[\[?[^\r\n]*\][ \t]*\r?$/m);
  const end = boundary < 0 ? source.length : boundary;
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const edits = [];
  const missing = [];
  for (const [key, value] of Object.entries(updates)) {
    const pattern = new RegExp(`^[ \\t\\uFEFF]*${key}[ \\t]*=`, "gm");
    const matches = [...masked.slice(0, end).matchAll(pattern)];
    if (matches.length > 1) throw new Error(`duplicate top-level ${key}`);
    if (matches.length === 0) {
      missing.push(`${key} = ${JSON.stringify(value)}${newline}`);
      continue;
    }
    const start = matches[0].index + matches[0][0].length;
    const assignment = /^[ \t]*(?:"(?:\\[^\r\n]|[^"\\\r\n])*"|'[^'\r\n]*')(?=[ \t]*(?:#|\r?$))/m.exec(source.slice(start, end));
    if (!assignment || assignment.index !== 0) throw new Error(`${key} must be a single-line string`);
    const spaces = /^[ \t]*/.exec(assignment[0])[0];
    edits.push({ start, end: start + assignment[0].length, text: spaces + JSON.stringify(value) });
  }
  let next = source;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    next = next.slice(0, edit.start) + edit.text + next.slice(edit.end);
  }
  // Prepend missing keys before any table, retaining a possible UTF-8 BOM.
  const bom = next.startsWith("\uFEFF") ? 1 : 0;
  return Buffer.from(next.slice(0, bom) + missing.join("") + next.slice(bom));
}

async function writeAtomic(path, bytes) {
  const temporary = `${path}.tmp-${randomUUID()}`;
  try {
    await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function syncModelCatalog(options = {}) {
  const env = options.env ?? process.env;
  const codexHome = resolve(options.codexHome ?? resolveCodexHome(env));
  const ref = options.ref ?? "main";
  if (!ref || ref.split("/").some((part) => !/^[A-Za-z0-9_.-]+$/.test(part) || /^\.+$/.test(part))) {
    throw new Error("ref must be a Git ref or commit hash");
  }
  const installRoot = options.installRoot ?? resolveInstallRoot(env);
  const state = await (options.readState ?? readState)(join(installRoot, "state.json"));
  const upstreamVersion = state.active?.upstreamVersion;
  if (!upstreamVersion) throw new Error("sync-models requires an active CCU runtime");
  compareStableVersions(upstreamVersion, upstreamVersion);
  const url = `https://raw.githubusercontent.com/openai/codex/${ref}/codex-rs/models-manager/models.json`;
  const network = createNetworkClient(await readSettings(installRoot), options);
  let raw;
  try {
    const response = await network.fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`model catalog request failed with HTTP ${response.status}`);
    raw = await response.text();
  } finally {
    await network.close();
  }
  const catalog = JSON.parse(raw);
  if (!Array.isArray(catalog.models) || catalog.models.length === 0) throw new Error("model catalog has no models");
  const models = catalog.models.filter((model) => model.minimal_client_version == null ||
    compareStableVersions(model.minimal_client_version, upstreamVersion) <= 0);
  if (models.length === 0) throw new Error(`no models support runtime ${upstreamVersion}`);
  if (options.setModel !== undefined && !models.some((model) => model.slug === options.setModel)) {
    throw new Error(`model ${options.setModel} is absent or requires a newer runtime`);
  }
  const catalogPath = join(codexHome, "model-catalogs", `ccu-${ref.replace(/[^A-Za-z0-9_.-]/g, "-")}.json`);
  const configPath = join(codexHome, "config.toml");
  const before = await readFile(configPath);
  const updates = { model_catalog_json: catalogPath.replaceAll("\\", "/") };
  if (options.setModel !== undefined) updates.model = options.setModel;
  const after = updateModelConfig(before, updates);
  const backupDirectory = join(codexHome, "backups");
  await mkdir(backupDirectory, { recursive: true });
  const backupPath = join(backupDirectory, `config-before-sync-models-${new Date().toISOString().replaceAll(":", "-")}-${randomUUID()}.toml`);
  await writeFile(backupPath, before, { flag: "wx", mode: 0o600 });
  await mkdir(join(codexHome, "model-catalogs"), { recursive: true });
  await writeAtomic(catalogPath, models.length === catalog.models.length ? raw : JSON.stringify({ ...catalog, models }, null, 2) + "\n");
  if (!(await readFile(configPath)).equals(before)) throw new Error("config.toml changed during sync; retry with the latest config");
  await writeAtomic(configPath, after);
  return { ref, upstreamVersion, models: models.length, filtered: catalog.models.length - models.length, catalogPath, backupPath, model: options.setModel };
}

export async function runSyncModels(args, options = {}) {
  const names = { "--ref": "ref", "--set-model": "setModel", "--codex-home": "codexHome" };
  const parsed = {};
  for (let index = 0; index < args.length; index += 2) {
    const name = names[args[index]];
    if (!name) throw new Error(`unknown sync-models option: ${args[index]}`);
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${args[index]} requires a value`);
    parsed[name] = value;
  }
  if (parsed.codexHome) parsed.codexHome = resolve(options.cwd ?? process.cwd(), parsed.codexHome);
  const report = await syncModelCatalog({ ...options, ...parsed });
  (options.stdout ?? process.stdout).write(JSON.stringify(report, null, 2) + "\n");
  return report;
}
