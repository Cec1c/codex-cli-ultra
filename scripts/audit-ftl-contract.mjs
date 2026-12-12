import { readFile, readdir } from "node:fs/promises";
import { extname, join, resolve } from "node:path";

import { dynamicKeys } from "./runtime-keys.mjs";
import { parse } from "@fluent/syntax";

const projectRoot = resolve(import.meta.dirname, "..");
const codexRoot = resolve(process.argv[2] ?? ".upstream/codex");
const tuiSourceRoot = join(codexRoot, "codex-rs", "tui", "src");

async function rustFiles(root) {
  const result = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.name === "tests" || entry.name === "snapshots") {
      continue;
    }
    const child = join(root, entry.name);
    if (entry.isDirectory()) {
      result.push(...await rustFiles(child));
    } else if (
      extname(entry.name) === ".rs" &&
      !entry.name.endsWith("_tests.rs") &&
      entry.name !== "i18n_tests.rs"
    ) {
      result.push(child);
    }
  }
  return result;
}

function templateIds(source) {
  const ast = parse(source);
  const junk = ast.body.filter((entry) => entry.type === "Junk");
  if (junk.length > 0) {
    throw new Error("FTL template contains invalid syntax");
  }
  return ast.body
    .filter((entry) => entry.type === "Message")
    .map((entry) => entry.id.name);
}

const [templateSource, catalogSource, files] = await Promise.all([
  readFile(join(projectRoot, "templates", "languages", "messages.en-US.ftl"), "utf8"),
  readFile(
    join(projectRoot, "research", "codex-0.144.5", "tui-messages.jsonl"),
    "utf8"
  ),
  rustFiles(tuiSourceRoot)
]);
const sources = await Promise.all(files.map((file) => readFile(file, "utf8")));
const source = sources.join("\n");
const dynamic = new Set(files.flatMap((path, i) =>
  [...dynamicKeys(path.slice(tuiSourceRoot.length + 1).replaceAll("\\", "/"), sources[i])]
));
// Retired keys support users who update their packs independently of the runtime.
// Pin each key explicitly so unrelated unused messages still fail this audit.
const compatibility = new Set(JSON.parse(await readFile(
  join(projectRoot, "research/codex-0.177.3/compatibility-keys.json"), "utf8"
)).keys);
const catalogKeys = new Set(
  catalogSource
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line).ftlKey)
);
const ids = templateIds(templateSource);
const templateKeys = new Set(ids);
const missingDynamic = [...dynamic].filter((id) => !templateKeys.has(id)).sort();
const missingCompatibility = [...compatibility].filter((id) => !templateKeys.has(id)).sort();
const coverage = ids.map((id) => {
  if (dynamic.has(id)) return { id, source: "runtime-dynamic" };
  if (source.includes(`"${id}"`)) return { id, source: "runtime-literal" };
  if (catalogKeys.has(id)) return { id, source: "catalog" };
  if (compatibility.has(id)) return { id, source: "compatibility" };
  return { id, source: "unused" };
});
const counts = Object.fromEntries(
  [...new Set(coverage.map((entry) => entry.source))]
    .sort()
    .map((name) => [name, coverage.filter((entry) => entry.source === name).length])
);
const unused = coverage
  .filter((entry) => entry.source === "unused")
  .map((entry) => entry.id);

process.stdout.write(JSON.stringify({
  schemaVersion: 1,
  codexRoot,
  templateMessages: ids.length,
  catalogMessages: catalogKeys.size,
  rustFiles: files.length,
  counts,
  missingDynamic,
  missingCompatibility,
  unused
}, null, 2) + "\n");

if (unused.length || missingDynamic.length || missingCompatibility.length || ids.length !== templateKeys.size) {
  process.exitCode = 1;
}
