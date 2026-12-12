import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { syncModelCatalog, updateModelConfig } from "../src/catalog/model-catalog-sync.mjs";
import { runCli } from "../src/cli.mjs";
import { manageMain } from "../src/manage-main.mjs";

const model = { slug: "gpt-6.2-astra", minimal_client_version: "0.166.0", prefer_websockets: true,
  experimental_supported_tools: ["literature_search_query", "clock"], future_field: { keep: true } };
const original = Buffer.from("\uFEFF# 保留注释\r\nmodel = 'old' # default\r\nmodel_reasoning_effort = \"xhigh\"\r\n" +
  "model_catalog_json = 'old.json'\r\nnotify = ['pwsh', 'C:\\Users\\me\\notify.ps1']\r\n" +
  "description = '''\r\nmodel = 'inside-string'\r\n[not-a-table]\r\n'''\r\n" +
  "[profiles.work]\r\nmodel = 'profile'\r\nmodel_catalog_json = 'profile.json'\r\n");

async function fixture(t, catalog = { models: [model], future_root: "preserved" }) {
  const codexHome = await mkdtemp(join(tmpdir(), "ccu-model-sync-"));
  t.after(() => rm(codexHome, { recursive: true, force: true }));
  await writeFile(join(codexHome, "config.toml"), original);
  await mkdir(join(codexHome, "model-catalogs"));
  await writeFile(join(codexHome, "model-catalogs", "historic.json"), "history");
  const raw = JSON.stringify(catalog, null, 4) + "\n";
  const requests = [];
  return { codexHome, raw, requests, installRoot: join(codexHome, "install"),
    readState: async (path) => {
      assert.equal(path, join(codexHome, "install", "state.json"));
      return { active: { upstreamVersion: "0.169.0" } };
    },
    fetchImpl: async (url) => { requests.push(url); return new Response(raw); } };
}

test("sync keeps official fields and bytes, backs up config, and only updates two top-level values", async (t) => {
  const options = await fixture(t);
  const result = await syncModelCatalog({ ...options, ref: "rust-v0.170.0", setModel: model.slug });
  assert.equal(result.upstreamVersion, "0.169.0");
  assert.equal(result.filtered, 0);
  assert.equal(await readFile(result.catalogPath, "utf8"), options.raw);
  assert.deepEqual(await readFile(result.backupPath), original);
  assert.deepEqual(await readFile(join(options.codexHome, "config.toml")), Buffer.from(original.toString()
    .replace("model = 'old'", `model = "${model.slug}"`)
    .replace("model_catalog_json = 'old.json'", `model_catalog_json = ${JSON.stringify(result.catalogPath.replaceAll("\\", "/"))}`)));
  assert.deepEqual(options.requests, ["https://raw.githubusercontent.com/openai/codex/rust-v0.170.0/codex-rs/models-manager/models.json"]);
  assert.equal(await readFile(join(options.codexHome, "model-catalogs", "historic.json"), "utf8"), "history");
  const again = await syncModelCatalog({ ...options, ref: "rust-v0.170.0" });
  assert.notEqual(again.backupPath, result.backupPath);
  assert.deepEqual((await readdir(join(options.codexHome, "model-catalogs"))).sort(), ["ccu-rust-v0.170.0.json", "historic.json"]);
});

test("0.177.3 sync preserves GPT-6.3-Astra, all seven effort levels and the official catalog bytes", async (t) => {
  const astra = {
    slug: "gpt-6.3-astra",
    minimal_client_version: "0.177.0",
    visibility: "list",
    supported_in_api: true,
    default_reasoning_level: "low",
    supported_reasoning_levels: ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
      .map((effort) => ({ effort }))
  };
  const fixtureData = await fixture(t, { models: [model, astra] });
  const options = { ...fixtureData, ref: "rust-v0.177.3", setModel: astra.slug };
  await assert.rejects(syncModelCatalog(options), /absent or requires/);
  assert.deepEqual(await readFile(join(options.codexHome, "config.toml")), original);
  const result = await syncModelCatalog({
    ...options,
    readState: async () => ({ active: { upstreamVersion: "0.177.3" } })
  });
  assert.equal(result.model, astra.slug);
  assert.equal(result.filtered, 0);
  assert.equal(await readFile(result.catalogPath, "utf8"), fixtureData.raw);
  assert.equal(fixtureData.requests.at(-1), "https://raw.githubusercontent.com/openai/codex/rust-v0.177.3/codex-rs/models-manager/models.json");
  const updated = await readFile(join(options.codexHome, "config.toml"), "utf8");
  assert.match(updated, /^model = "gpt-6\.3-astra"/m);
  assert.match(updated, /^model_reasoning_effort = "xhigh"/m);
  assert.match(updated, /\[profiles\.work\]\r\nmodel = 'profile'/);
});

test("filters by numeric client version and preserves metadata; omitted set-model retains the default", async (t) => {
  const compatible = [model, { slug: "old", minimal_client_version: "0.99.0" },
    { slug: "equal", minimal_client_version: "0.169.0" }, { slug: "unrestricted" }];
  const options = await fixture(t, { models: [...compatible, { slug: "new", minimal_client_version: "0.170.0" }], extra: [42] });
  const result = await syncModelCatalog({ ...options, ref: "feature/new-models" });
  assert.equal(result.models, 4);
  assert.equal(result.filtered, 1);
  assert.match(result.catalogPath, /ccu-feature-new-models\.json$/);
  assert.deepEqual(JSON.parse(await readFile(result.catalogPath, "utf8")), { models: compatible, extra: [42] });
  assert.deepEqual(await readFile(join(options.codexHome, "config.toml")), Buffer.from(original.toString()
    .replace("model_catalog_json = 'old.json'", `model_catalog_json = ${JSON.stringify(result.catalogPath.replaceAll("\\", "/"))}`)));
});

test("missing keys are inserted before tables while BOM, CRLF, and multiline strings remain intact", () => {
  const bytes = Buffer.from("\uFEFF# header\r\nnotify = [\r\n  'C:\\a\\b',\r\n]\r\n[profiles.work]\r\nmodel = 'nested'");
  assert.deepEqual(updateModelConfig(bytes, { model: "new" }), Buffer.from("\uFEFFmodel = \"new\"\r\n" + bytes.toString().slice(1)));
  const multiline = Buffer.from('note = """\nmodel = "fake"\n[table]\n"""\nmodel = "old"');
  assert.equal(updateModelConfig(multiline, { model: "new" }).toString(), multiline.toString().replace('model = "old"', 'model = "new"'));
  assert.equal(updateModelConfig(Buffer.alloc(0), { model: "new" }).toString(), 'model = "new"\n');
});

test("errors do not change config or create a catalog/backup", async (t) => {
  const options = await fixture(t);
  const cases = [
    [{ setModel: "missing" }, /absent or requires/],
    [{ fetchImpl: async () => new Response("failed", { status: 503 }) }, /HTTP 503/],
    [{ fetchImpl: async () => new Response("broken") }, /JSON/],
    [{ fetchImpl: async () => new Response('{"models":[]}') }, /no models/],
    [{ fetchImpl: async () => new Response('{"models":[{"slug":"future","minimal_client_version":"1.0.0"}]}') }, /no models support/],
    [{ fetchImpl: async () => new Response('{"models":[{"slug":"bad","minimal_client_version":"invalid"}]}') }, /invalid stable version/],
    [{ readState: async () => ({ active: null }) }, /active CCU runtime/],
    [{ ref: "../escape" }, /Git ref/]
  ];
  for (const [overrides, error] of cases) {
    await assert.rejects(syncModelCatalog({ ...options, ...overrides }), error);
    assert.deepEqual(await readFile(join(options.codexHome, "config.toml")), original);
    assert.deepEqual((await readdir(options.codexHome)).sort(), ["config.toml", "model-catalogs"]);
  }
});

test("a target rejected by the runtime version filter cannot become the default", async (t) => {
  const options = await fixture(t, { models: [model, { slug: "future", minimal_client_version: "0.170.0" }] });
  await assert.rejects(syncModelCatalog({ ...options, setModel: "future" }), /absent or requires/);
  assert.deepEqual(await readFile(join(options.codexHome, "config.toml")), original);
});

test("ambiguous config assignments fail before writing", () => {
  assert.throws(() => updateModelConfig(Buffer.from("model='a'\nmodel='b'\n"), { model: "c" }), /duplicate/);
  assert.throws(() => updateModelConfig(Buffer.from("model=123\n"), { model: "c" }), /single-line string/);
  assert.throws(() => updateModelConfig(Buffer.from([255]), { model: "c" }), /UTF-8/);
});

test("source CLI and installed manager command both route sync-models with explicit and default refs", async (t) => {
  const options = await fixture(t);
  let output = "";
  const stdout = { write(chunk) { output += chunk; } };
  const result = await runCli(["sync-models", "--ref", "rust-v0.170.0", "--set-model", model.slug,
    "--codex-home", options.codexHome], { stdout, syncOptions: options });
  assert.deepEqual(JSON.parse(output), result);
  output = "";
  assert.equal(await manageMain({ ...options, args: ["sync-models", "--codex-home", options.codexHome], stdout }), 0);
  assert.equal(JSON.parse(output).ref, "main");
  for (const args of [["--ref"], ["--set-model", "--ref", "main"], ["--typo", "value"]]) {
    await assert.rejects(manageMain({ ...options, args: ["sync-models", ...args], stdout }), /requires a value|unknown sync-models/);
  }
});
