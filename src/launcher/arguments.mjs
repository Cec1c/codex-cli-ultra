const COMMANDS_WITHOUT_INTERACTIVE_TUI = new Set([
  "agents", "exec", "e", "review", "login", "logout", "mcp", "plugin",
  "app-server", "remote-control", "app", "completion", "update", "doctor",
  "debug", "apply", "a", "queue", "archive", "delete", "cloud",
  "exec-server", "features", "help", "sandbox", "execpolicy", "tcp-tunnel",
  "migrate-rollouts", "migrate-nfs-db", "git-credential", "unarchive", "cloud-tasks",
  "responses-api-proxy", "stdio-to-uds"
]);

const OPTIONS_WITH_VALUES = new Set([
  "-c", "--config", "--enable", "--disable", "--remote", "--remote-auth-token-env",
  "-m", "--model", "--local-provider", "-p", "--profile", "-s", "--sandbox",
  "-a", "--ask-for-approval", "-C", "--cd", "--add-dir", "-i", "--image"
]);

export function launchArguments(selection, args, runtime, env) {
  if (selection.kind !== "ultra" || !runtime.isWindows || env.CODEX_CCU_USE_DAEMON === "1") {
    return args;
  }
  if (args.length === 1 && ["--i18n-self-check", "--version", "-V", "--help", "-h"].includes(args[0])) {
    return args;
  }
  const flags = args.slice(0, args.includes("--") ? args.indexOf("--") : args.length);
  if (flags.some((arg) => arg === "--no-daemon" || arg === "--remote" || arg.startsWith("--remote="))) {
    return args;
  }
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") break;
    if (OPTIONS_WITH_VALUES.has(arg)) { i += 1; continue; }
    if (arg.startsWith("-")) continue;
    if (COMMANDS_WITHOUT_INTERACTIVE_TUI.has(arg)) return args;
    break;
  }
  // Disabling daemon_auto_start only prevents creation: an existing daemon
  // can still be reused. --no-daemon also excludes implicit socket discovery.
  return ["--no-daemon", ...args];
}
