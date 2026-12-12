// Follow the identifiers used by the Rust pickers, including Strum's canonical
// display value. A serialized legacy alias is not a second runtime message.
function* pickerItems(source, name, prefix) {
  const body = source.match(new RegExp("enum " + name + "\\s*\\{([\\s\\S]*?)\\n\\}"))?.[1];
  if (!body) return;
  const variants = body.replace(/^\s*\/\/.*$/gm, "");
  for (const [, attrs, variant] of variants.matchAll(/(?:#\[strum\(([\s\S]*?)\)\]\s*)?([A-Z]\w*)\s*,/g)) {
    const id = attrs?.match(/to_string\s*=\s*"([^"]+)"/)?.[1]
      ?? variant.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
    yield prefix + "-" + id + "-name";
    yield prefix + "-" + id + "-description";
  }
}

export function* dynamicKeys(file, source) {
  if (file === "bottom_pane/status_line_setup.rs" && source.includes('"status-line-item"')) {
    yield* pickerItems(source, "StatusLineItem", "status-line-item");
  }
  if (file === "bottom_pane/title_setup.rs" && source.includes('"title-item"')) {
    yield* pickerItems(source, "TerminalTitleItem", "title-item");
  }
  if (file === "keymap_setup/actions.rs") {
    const table = source.split("define_keymap_actions!")[1] ?? "";
    for (const [, context, body] of table.matchAll(/^\s*(\w+)\s+"[^"]+"\s*\{([\s\S]*?)^\s*\}/gm)) {
      const group = context.replaceAll("_", "-");
      yield "keymap-context-" + group + "-label";
      for (const [, action] of body.matchAll(/^\s*(\w+)\s*(?:\[\w+\])?\s*=>\s*"/gm)) {
        const id = action.replaceAll("_", "-");
        // The fork provides a custom English-only label for change_host.
        if (action !== "change_host") yield "keymap-action-" + id + "-label";
        yield "keymap-action-" + group + "-" + id + "-description";
      }
    }
  }
  if (file === "keymap_setup/picker.rs") {
    for (const [, id] of source.matchAll(/KeymapContextTab\s*\{\s*id:\s*"([a-z-]+)"/g)) {
      yield "keymap-tab-" + id + "-label";
      yield "keymap-tab-" + id + "-description";
    }
  }
  if (file === "chatwidget/model_popups.rs") {
    for (const [, key] of source.matchAll(/Some\(\(\s*"((?:model|reasoning)-description-[a-z0-9-]+)"/g)) yield key;
  }
}
