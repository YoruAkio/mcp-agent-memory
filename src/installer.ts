import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline/promises";

import { DEFAULT_WARN_THRESHOLD, PACKAGE_NAME, normalizeTarget } from "./config";
import type { CliOptions, ClientId, InstallTarget, RunnerId } from "./config";
import { atomicWriteFile } from "./frontmatter";

export const DEFAULT_SERVER_KEY = "mcp-agent-memory";

export const ALL_CLIENTS: readonly ClientId[] = [
  "antigravity",
  "claude-desktop",
  "claude-code",
  "codex",
  "opencode",
  "cursor",
  "windsurf",
  "gemini-cli",
  "vscode",
];

export const CLIENT_LABELS: Record<ClientId, string> = {
  antigravity: "Antigravity",
  "claude-desktop": "Claude Desktop",
  "claude-code": "Claude Code",
  codex: "Codex CLI",
  opencode: "OpenCode",
  cursor: "Cursor",
  windsurf: "Windsurf",
  "gemini-cli": "Gemini CLI",
  vscode: "VS Code",
};

export type ConfigFormat =
  | "mcpServers"
  | "claude-code"
  | "vscode"
  | "opencode"
  | "codex";

export const CLIENT_FORMATS: Record<ClientId, ConfigFormat> = {
  antigravity: "mcpServers",
  "claude-desktop": "mcpServers",
  "claude-code": "claude-code",
  codex: "codex",
  opencode: "opencode",
  cursor: "mcpServers",
  windsurf: "mcpServers",
  "gemini-cli": "mcpServers",
  vscode: "vscode",
};

export type ServerEntry = {
  command: string;
  args: string[];
};

export type ResolvePathOptions = {
  platform?: NodeJS.Platform;
  homedir?: string;
  env?: NodeJS.ProcessEnv;
};

export function resolveClientConfigPath(
  client: ClientId,
  opts?: ResolvePathOptions,
): string {
  const platform = opts?.platform ?? process.platform;
  const home = opts?.homedir ?? os.homedir();
  const env = opts?.env ?? process.env;

  switch (client) {
    case "antigravity":
      return path.join(home, ".gemini", "config", "mcp_config.json");

    case "claude-desktop": {
      if (platform === "win32") {
        const appData = env.APPDATA ?? path.join(home, "AppData", "Roaming");
        return path.join(appData, "Claude", "claude_desktop_config.json");
      }
      if (platform === "darwin") {
        return path.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
      }
      const xdgConfig = env.XDG_CONFIG_HOME ?? path.join(home, ".config");
      return path.join(xdgConfig, "Claude", "claude_desktop_config.json");
    }

    case "claude-code":
      return env.CLAUDE_CONFIG_DIR
        ? path.join(env.CLAUDE_CONFIG_DIR, ".claude.json")
        : path.join(home, ".claude.json");

    case "codex":
      return env.CODEX_HOME
        ? path.join(env.CODEX_HOME, "config.toml")
        : path.join(home, ".codex", "config.toml");

    case "opencode": {
      if (platform === "win32") {
        return path.join(home, ".config", "opencode", "opencode.json");
      }
      const xdgConfig = env.XDG_CONFIG_HOME ?? path.join(home, ".config");
      return path.join(xdgConfig, "opencode", "opencode.json");
    }

    case "cursor":
      return path.join(home, ".cursor", "mcp.json");

    case "windsurf":
      return path.join(home, ".codeium", "windsurf", "mcp_config.json");

    case "gemini-cli":
      return path.join(home, ".gemini", "settings.json");

    case "vscode": {
      if (platform === "win32") {
        const appData = env.APPDATA ?? path.join(home, "AppData", "Roaming");
        return path.join(appData, "Code", "User", "mcp.json");
      }
      if (platform === "darwin") {
        return path.join(home, "Library", "Application Support", "Code", "User", "mcp.json");
      }
      const xdgConfig = env.XDG_CONFIG_HOME ?? path.join(home, ".config");
      return path.join(xdgConfig, "Code", "User", "mcp.json");
    }
  }
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

function detectionCandidates(
  client: ClientId,
  opts?: ResolvePathOptions,
): string[] {
  const home = opts?.homedir ?? os.homedir();
  const env = opts?.env ?? process.env;
  const configPath = resolveClientConfigPath(client, opts);

  switch (client) {
    case "claude-code":
      return [configPath, env.CLAUDE_CONFIG_DIR ?? path.join(home, ".claude")];
    case "gemini-cli":
      return [configPath, path.join(home, ".gemini")];
    default:
      return [configPath, path.dirname(configPath)];
  }
}

export async function detectInstalledClients(
  opts?: ResolvePathOptions,
): Promise<ClientId[]> {
  const detected: ClientId[] = [];
  for (const client of ALL_CLIENTS) {
    const candidates = detectionCandidates(client, opts);
    for (const candidate of candidates) {
      if (await pathExists(candidate)) {
        detected.push(client);
        break;
      }
    }
  }
  return detected;
}

function toPortablePath(filePath: string): string {
  return path.resolve(filePath).replace(/\\/g, "/");
}

export function buildServerEntry(opts: {
  runner: RunnerId;
  localEntryPath?: string;
  configDir?: string;
  projectDir?: string;
  disableGlobal?: boolean;
  warnThreshold?: number;
}): ServerEntry {
  const extraArgs: string[] = [];

  if (opts.configDir) {
    extraArgs.push("--config-dir", toPortablePath(opts.configDir));
  }
  if (opts.projectDir) {
    extraArgs.push("--project-dir", toPortablePath(opts.projectDir));
  }
  if (opts.disableGlobal) {
    extraArgs.push("--disable-global");
  }
  if (opts.warnThreshold !== undefined) {
    extraArgs.push("--warn-threshold", String(opts.warnThreshold));
  }

  if (opts.runner === "npx") {
    return {
      command: "npx",
      args: ["-y", PACKAGE_NAME, ...extraArgs],
    };
  }

  if (opts.runner === "local") {
    if (!opts.localEntryPath) {
      throw new Error("localEntryPath is required when runner is 'local'.");
    }
    return {
      command: "node",
      args: [toPortablePath(opts.localEntryPath), ...extraArgs],
    };
  }

  return {
    command: "bunx",
    args: [PACKAGE_NAME, ...extraArgs],
  };
}

function formatJsonServerValue(
  format: Exclude<ConfigFormat, "codex">,
  entry: ServerEntry,
): Record<string, unknown> {
  switch (format) {
    case "claude-code":
    case "vscode":
      return {
        type: "stdio",
        command: entry.command,
        args: entry.args,
      };
    case "opencode":
      return {
        type: "local",
        command: [entry.command, ...entry.args],
        enabled: true,
      };
    case "mcpServers":
      return {
        command: entry.command,
        args: entry.args,
      };
  }
}

function jsonRootKey(format: Exclude<ConfigFormat, "codex">): string {
  switch (format) {
    case "vscode":
      return "servers";
    case "opencode":
      return "mcp";
    default:
      return "mcpServers";
  }
}

function formatTomlBlock(entry: ServerEntry, serverKey = DEFAULT_SERVER_KEY): string {
  const argsToml = `[${entry.args.map((a) => JSON.stringify(a)).join(", ")}]`;
  return [
    `[mcp_servers.${serverKey}]`,
    `command = ${JSON.stringify(entry.command)}`,
    `args = ${argsToml}`,
    "enabled = true",
  ].join("\n");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isTargetTomlHeader(line: string, serverKey: string): boolean {
  const escaped = escapeRegExp(serverKey);
  const re = new RegExp(
    `^\\s*\\[mcp_servers\\.(?:${escaped}|"${escaped}")(?:\\.[\\w."-]+)?\\]\\s*(?:#.*)?$`,
  );
  return re.test(line);
}

function isAnyTomlHeader(line: string): boolean {
  return /^\s*\[/.test(line);
}

function splitTomlRanges(lines: string[], serverKey: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let i = 0;
  while (i < lines.length) {
    if (isTargetTomlHeader(lines[i]!, serverKey)) {
      const start = i;
      i++;
      while (i < lines.length && !isAnyTomlHeader(lines[i]!)) {
        i++;
      }
      ranges.push([start, i]);
    } else {
      i++;
    }
  }
  return ranges;
}

export function upsertCodexToml(
  existing: string,
  entry: ServerEntry,
  serverKey = DEFAULT_SERVER_KEY,
): string {
  const block = formatTomlBlock(entry, serverKey);
  const normalized = existing.replace(/\r\n/g, "\n");

  if (normalized.trim().length === 0) {
    return `${block}\n`;
  }

  const lines = normalized.split("\n");
  const ranges = splitTomlRanges(lines, serverKey);

  if (ranges.length === 0) {
    const trimmedEnd = normalized.replace(/\s+$/, "");
    return `${trimmedEnd}\n\n${block}\n`;
  }

  const firstStart = ranges[0]![0];
  const keptLines: string[] = [];
  let cursor = 0;
  let inserted = false;

  for (const [start, end] of ranges) {
    keptLines.push(...lines.slice(cursor, start));
    if (!inserted && start === firstStart) {
      keptLines.push(...block.split("\n"), "");
      inserted = true;
    }
    cursor = end;
  }
  keptLines.push(...lines.slice(cursor));

  return `${keptLines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "")}\n`;
}

export function removeCodexToml(
  existing: string,
  serverKey = DEFAULT_SERVER_KEY,
): { content: string; removed: boolean } {
  const normalized = existing.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const ranges = splitTomlRanges(lines, serverKey);

  if (ranges.length === 0) {
    return { content: existing, removed: false };
  }

  const keptLines: string[] = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    keptLines.push(...lines.slice(cursor, start));
    cursor = end;
  }
  keptLines.push(...lines.slice(cursor));

  const cleaned = keptLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return {
    content: cleaned.length > 0 ? `${cleaned}\n` : "",
    removed: true,
  };
}

export function formatEntryPreview(
  format: ConfigFormat,
  entry: ServerEntry,
  serverKey = DEFAULT_SERVER_KEY,
): string {
  if (format === "codex") {
    return formatTomlBlock(entry, serverKey);
  }
  const rootKey = jsonRootKey(format);
  return JSON.stringify(
    { [rootKey]: { [serverKey]: formatJsonServerValue(format, entry) } },
    null,
    2,
  );
}

async function readJsonConfigObject(
  configPath: string,
): Promise<{ exists: boolean; data: Record<string, unknown> }> {
  let raw: string;
  try {
    raw = await fs.readFile(configPath, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { exists: false, data: {} };
    }
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Invalid JSON in ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Expected a JSON object at top level of ${configPath}.`);
  }

  return { exists: true, data: parsed as Record<string, unknown> };
}

function inferFormat(configPath: string, explicit?: ConfigFormat): ConfigFormat {
  if (explicit) return explicit;
  return configPath.toLowerCase().endsWith(".toml") ? "codex" : "mcpServers";
}

export type InstallFileResult = {
  configPath: string;
  format: ConfigFormat;
  entry: ServerEntry;
  created: boolean;
  written: boolean;
};

export async function installIntoConfigFile(
  configPath: string,
  entry: ServerEntry,
  opts?: { dryRun?: boolean; serverKey?: string; format?: ConfigFormat },
): Promise<InstallFileResult> {
  const serverKey = opts?.serverKey ?? DEFAULT_SERVER_KEY;
  const dryRun = opts?.dryRun === true;
  const format = inferFormat(configPath, opts?.format);

  if (format === "codex") {
    let existing = "";
    let exists = true;
    try {
      existing = await fs.readFile(configPath, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        exists = false;
      } else {
        throw error;
      }
    }

    const nextToml = upsertCodexToml(existing, entry, serverKey);
    if (!dryRun) {
      await fs.mkdir(path.dirname(configPath), { recursive: true });
      await atomicWriteFile(configPath, nextToml);
    }

    return {
      configPath,
      format,
      entry,
      created: !exists,
      written: !dryRun,
    };
  }

  const rootKey = jsonRootKey(format);
  const { exists, data } = await readJsonConfigObject(configPath);
  const existingSection = data[rootKey];
  if (
    existingSection !== undefined &&
    (!existingSection || typeof existingSection !== "object" || Array.isArray(existingSection))
  ) {
    throw new Error(`Expected "${rootKey}" in ${configPath} to be a JSON object.`);
  }

  const nextData: Record<string, unknown> = {
    ...data,
    [rootKey]: {
      ...((existingSection as Record<string, unknown> | undefined) ?? {}),
      [serverKey]: formatJsonServerValue(format, entry),
    },
  };

  if (!dryRun) {
    await fs.mkdir(path.dirname(configPath), { recursive: true });
    await atomicWriteFile(configPath, `${JSON.stringify(nextData, null, 2)}\n`);
  }

  return {
    configPath,
    format,
    entry,
    created: !exists,
    written: !dryRun,
  };
}

export async function installForClient(
  client: ClientId,
  entry: ServerEntry,
  opts?: { dryRun?: boolean; serverKey?: string; resolvePathOpts?: ResolvePathOptions },
): Promise<InstallFileResult> {
  return installIntoConfigFile(
    resolveClientConfigPath(client, opts?.resolvePathOpts),
    entry,
    {
      dryRun: opts?.dryRun,
      serverKey: opts?.serverKey,
      format: CLIENT_FORMATS[client],
    },
  );
}

export type UninstallFileResult = {
  configPath: string;
  format: ConfigFormat;
  removed: boolean;
  written: boolean;
};

export async function uninstallFromConfigFile(
  configPath: string,
  opts?: { dryRun?: boolean; serverKey?: string; format?: ConfigFormat },
): Promise<UninstallFileResult> {
  const serverKey = opts?.serverKey ?? DEFAULT_SERVER_KEY;
  const dryRun = opts?.dryRun === true;
  const format = inferFormat(configPath, opts?.format);

  if (format === "codex") {
    let existing = "";
    try {
      existing = await fs.readFile(configPath, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { configPath, format, removed: false, written: false };
      }
      throw error;
    }

    const { content, removed } = removeCodexToml(existing, serverKey);
    if (!removed) {
      return { configPath, format, removed: false, written: false };
    }
    if (!dryRun) {
      await atomicWriteFile(configPath, content);
    }
    return { configPath, format, removed: true, written: !dryRun };
  }

  const rootKey = jsonRootKey(format);
  const { exists, data } = await readJsonConfigObject(configPath);
  if (!exists) {
    return { configPath, format, removed: false, written: false };
  }

  const existingSection = data[rootKey];
  if (!existingSection || typeof existingSection !== "object" || Array.isArray(existingSection)) {
    return { configPath, format, removed: false, written: false };
  }

  const sectionMap = { ...(existingSection as Record<string, unknown>) };
  if (!(serverKey in sectionMap)) {
    return { configPath, format, removed: false, written: false };
  }

  delete sectionMap[serverKey];
  const nextData: Record<string, unknown> = {
    ...data,
    [rootKey]: sectionMap,
  };

  if (!dryRun) {
    await atomicWriteFile(configPath, `${JSON.stringify(nextData, null, 2)}\n`);
  }

  return {
    configPath,
    format,
    removed: true,
    written: !dryRun,
  };
}

export async function uninstallForClient(
  client: ClientId,
  opts?: { dryRun?: boolean; serverKey?: string; resolvePathOpts?: ResolvePathOptions },
): Promise<UninstallFileResult> {
  return uninstallFromConfigFile(
    resolveClientConfigPath(client, opts?.resolvePathOpts),
    {
      dryRun: opts?.dryRun,
      serverKey: opts?.serverKey,
      format: CLIENT_FORMATS[client],
    },
  );
}

export type PromptIO = {
  ask(question: string): Promise<string>;
  write(line: string): void;
  close(): void;
};

export function createTerminalPromptIO(): PromptIO {
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return {
    ask: (question) => rl.question(question),
    write: (line) => {
      process.stdout.write(`${line}\n`);
    },
    close: () => rl.close(),
  };
}

export type InstallerDeps = {
  io?: PromptIO;
  isInteractive?: boolean;
  localEntryPath?: string;
  resolvePathOpts?: ResolvePathOptions;
};

type ResolvedTargetItem = {
  label: string;
  configPath: string;
  format: ConfigFormat;
};

async function expandTargets(
  targets: InstallTarget[],
  resolvePathOpts?: ResolvePathOptions,
): Promise<ResolvedTargetItem[]> {
  const clients: ClientId[] = [];
  for (const target of targets) {
    if (target === "all") {
      for (const c of ALL_CLIENTS) {
        if (!clients.includes(c)) clients.push(c);
      }
    } else if (target === "detected") {
      const found = await detectInstalledClients(resolvePathOpts);
      for (const c of found) {
        if (!clients.includes(c)) clients.push(c);
      }
    } else if (!clients.includes(target)) {
      clients.push(target);
    }
  }

  return clients.map((client) => ({
    label: CLIENT_LABELS[client],
    configPath: resolveClientConfigPath(client, resolvePathOpts),
    format: CLIENT_FORMATS[client],
  }));
}

async function promptSingleChoice(
  io: PromptIO,
  prompt: string,
  validValues: string[],
  defaultIndex: number,
): Promise<number> {
  while (true) {
    const answer = (await io.ask(prompt)).trim();
    if (answer.length === 0) return defaultIndex;
    const num = Number(answer);
    if (Number.isInteger(num) && num >= 1 && num <= validValues.length) {
      return num - 1;
    }
    const lower = answer.toLowerCase();
    const byName = validValues.findIndex((v) => v.toLowerCase() === lower);
    if (byName !== -1) return byName;
    io.write(`Please enter a number between 1 and ${validValues.length}.`);
  }
}

async function promptClientSelection(
  io: PromptIO,
  detected: ClientId[],
): Promise<InstallTarget[]> {
  const defaultHint = detected.length > 0 ? "detected" : "1";
  while (true) {
    const raw = (await io.ask(`Clients (e.g. 1,4,5 or detected or all) [${defaultHint}]: `)).trim();
    if (raw.length === 0) {
      return detected.length > 0 ? ["detected"] : [ALL_CLIENTS[0]!];
    }

    const tokens = raw
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    const chosen: InstallTarget[] = [];
    let invalid = false;

    for (const token of tokens) {
      const num = Number(token);
      if (Number.isInteger(num) && num >= 1 && num <= ALL_CLIENTS.length) {
        const client = ALL_CLIENTS[num - 1]!;
        if (!chosen.includes(client)) chosen.push(client);
        continue;
      }
      if (num === ALL_CLIENTS.length + 1) {
        if (!chosen.includes("detected")) chosen.push("detected");
        continue;
      }
      if (num === ALL_CLIENTS.length + 2) {
        if (!chosen.includes("all")) chosen.push("all");
        continue;
      }
      const normalized = normalizeTarget(token);
      if (normalized) {
        if (!chosen.includes(normalized)) chosen.push(normalized);
        continue;
      }
      invalid = true;
      io.write(`Unrecognized selection "${token}".`);
      break;
    }

    if (!invalid && chosen.length > 0) {
      return chosen;
    }
  }
}

async function promptWarnThreshold(io: PromptIO, fallback: number): Promise<number> {
  while (true) {
    const answer = (await io.ask(`High-budget warning threshold % [${fallback}]: `)).trim();
    if (answer.length === 0) return fallback;
    const num = Number(answer);
    if (Number.isFinite(num) && num >= 1 && num <= 100) {
      return num;
    }
    io.write("Please enter a number between 1 and 100.");
  }
}

function isAffirmative(raw: string): boolean {
  const normalized = raw.trim().toLowerCase();
  return normalized === "" || normalized === "y" || normalized === "yes";
}

function printClientMenu(
  io: PromptIO,
  detected: ClientId[],
  resolvePathOpts?: ResolvePathOptions,
): void {
  ALL_CLIENTS.forEach((client, index) => {
    const cfgPath = resolveClientConfigPath(client, resolvePathOpts);
    const badge = detected.includes(client) ? " [detected]" : "";
    io.write(`  ${index + 1}. ${CLIENT_LABELS[client]}${badge} (${cfgPath})`);
  });
  io.write(`  ${ALL_CLIENTS.length + 1}. Detected only (${detected.length} found)`);
  io.write(`  ${ALL_CLIENTS.length + 2}. All clients`);
}

function printEntryPreviews(
  io: PromptIO,
  targetPaths: ResolvedTargetItem[],
  entry: ServerEntry,
): void {
  const seenFormats = new Set<ConfigFormat>();
  for (const item of targetPaths) {
    if (seenFormats.has(item.format)) continue;
    seenFormats.add(item.format);
    if (seenFormats.size > 1) io.write("");
    io.write(formatEntryPreview(item.format, entry));
  }
}

export async function runInstallCommand(
  options: CliOptions,
  deps: InstallerDeps = {},
): Promise<{ cancelled: boolean; results: InstallFileResult[] }> {
  const ownsIo = !deps.io;
  const isInteractive = deps.isInteractive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const io = deps.io ?? createTerminalPromptIO();

  const shouldPrompt =
    !options.configPath &&
    options.targets.length === 0 &&
    !options.yes &&
    isInteractive;

  try {
    let targetPaths: ResolvedTargetItem[];
    let runner: RunnerId = options.runner ?? "bunx";
    let disableGlobal = options.disableGlobal === true;
    let warnThreshold = options.warnThreshold;
    let projectDir = options.projectDir;

    if (shouldPrompt) {
      const detected = await detectInstalledClients(deps.resolvePathOpts);
      io.write(`${PACKAGE_NAME} installer`);
      io.write("");
      io.write("Select MCP client(s):");
      printClientMenu(io, detected, deps.resolvePathOpts);

      const selectedTargets = await promptClientSelection(io, detected);
      targetPaths = await expandTargets(selectedTargets, deps.resolvePathOpts);
      if (targetPaths.length === 0) {
        io.write("No clients matched your selection. Nothing to do.");
        return { cancelled: true, results: [] };
      }

      if (!options.runner) {
        io.write("");
        io.write("Select runner:");
        io.write("  1. bunx (default, fast single-file runner)");
        io.write("  2. npx (Node.js fallback)");
        io.write("  3. local build (node <path-to-dist/index.js>)");
        const runnerIndex = await promptSingleChoice(io, "Runner [1]: ", ["bunx", "npx", "local"], 0);
        runner = (["bunx", "npx", "local"] as const)[runnerIndex]!;
      }

      if (options.disableGlobal === undefined) {
        io.write("");
        io.write("Select memory scope:");
        io.write("  1. Global + Project (default)");
        io.write("  2. Project-only (--disable-global)");
        const scopeIndex = await promptSingleChoice(io, "Scope [1]: ", ["both", "project"], 0);
        disableGlobal = scopeIndex === 1;
      }

      if (options.warnThreshold === undefined) {
        io.write("");
        warnThreshold = await promptWarnThreshold(io, DEFAULT_WARN_THRESHOLD);
      }

      if (options.projectDir === undefined) {
        const rawProjectDir = (
          await io.ask("Pin default project directory (optional, blank for multi-workspace): ")
        ).trim();
        if (rawProjectDir.length > 0) {
          projectDir = path.resolve(rawProjectDir);
        }
      }
    } else if (options.configPath) {
      targetPaths = [
        {
          label: "Custom config",
          configPath: options.configPath,
          format: inferFormat(options.configPath),
        },
      ];
    } else if (options.targets.length > 0) {
      targetPaths = await expandTargets(options.targets, deps.resolvePathOpts);
      if (targetPaths.length === 0) {
        io.write("No detected MCP clients found. Specify a client explicitly or pass --config-path <path>.");
        return { cancelled: true, results: [] };
      }
    } else {
      throw new Error(
        "No target specified in non-interactive mode. Pass client name(s), detected, all, or --config-path <path>.",
      );
    }

    const entry = buildServerEntry({
      runner,
      localEntryPath: deps.localEntryPath,
      configDir: options.configDir,
      projectDir,
      disableGlobal,
      warnThreshold:
        shouldPrompt && warnThreshold === DEFAULT_WARN_THRESHOLD ? undefined : warnThreshold,
    });

    if (shouldPrompt) {
      io.write("");
      io.write("Config files to update:");
      for (const item of targetPaths) {
        io.write(`  - ${item.label}: ${item.configPath}`);
      }
      io.write("");
      printEntryPreviews(io, targetPaths, entry);
      io.write("");
      const confirm = await io.ask(
        options.dryRun ? "Dry run only. Continue? [Y/n]: " : "Write configuration? [Y/n]: ",
      );
      if (!isAffirmative(confirm)) {
        io.write("Cancelled. No files were modified.");
        return { cancelled: true, results: [] };
      }
    }

    const results: InstallFileResult[] = [];
    for (const item of targetPaths) {
      const res = await installIntoConfigFile(item.configPath, entry, {
        dryRun: options.dryRun,
        format: item.format,
      });
      results.push(res);
      if (options.dryRun) {
        io.write(`[dry-run] Would update ${item.label}: ${res.configPath}`);
      } else {
        const action = res.created ? "Created" : "Updated";
        io.write(`${action} ${item.label}: ${res.configPath}`);
      }
    }

    if (options.dryRun) {
      printEntryPreviews(io, targetPaths, entry);
    }

    return { cancelled: false, results };
  } finally {
    if (ownsIo) {
      io.close();
    }
  }
}

export async function runUninstallCommand(
  options: CliOptions,
  deps: InstallerDeps = {},
): Promise<{ cancelled: boolean; results: UninstallFileResult[] }> {
  const ownsIo = !deps.io;
  const isInteractive = deps.isInteractive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const io = deps.io ?? createTerminalPromptIO();

  const shouldPrompt =
    !options.configPath &&
    options.targets.length === 0 &&
    !options.yes &&
    isInteractive;

  try {
    let targetPaths: ResolvedTargetItem[];
    if (shouldPrompt) {
      const detected = await detectInstalledClients(deps.resolvePathOpts);
      io.write(`${PACKAGE_NAME} uninstaller`);
      io.write("");
      io.write("Select MCP client(s) to remove from:");
      printClientMenu(io, detected, deps.resolvePathOpts);

      const selectedTargets = await promptClientSelection(io, detected);
      targetPaths = await expandTargets(selectedTargets, deps.resolvePathOpts);
      if (targetPaths.length === 0) {
        io.write("No clients matched your selection. Nothing to do.");
        return { cancelled: true, results: [] };
      }

      const confirm = await io.ask("Remove mcp-agent-memory entry? [Y/n]: ");
      if (!isAffirmative(confirm)) {
        io.write("Cancelled. No files were modified.");
        return { cancelled: true, results: [] };
      }
    } else if (options.configPath) {
      targetPaths = [
        {
          label: "Custom config",
          configPath: options.configPath,
          format: inferFormat(options.configPath),
        },
      ];
    } else if (options.targets.length > 0) {
      targetPaths = await expandTargets(options.targets, deps.resolvePathOpts);
      if (targetPaths.length === 0) {
        io.write("No detected MCP clients found.");
        return { cancelled: true, results: [] };
      }
    } else {
      throw new Error(
        "No target specified in non-interactive mode. Pass client name(s), detected, all, or --config-path <path>.",
      );
    }

    const results: UninstallFileResult[] = [];
    for (const item of targetPaths) {
      const res = await uninstallFromConfigFile(item.configPath, {
        dryRun: options.dryRun,
        format: item.format,
      });
      results.push(res);
      if (!res.removed) {
        io.write(`Skipped ${item.label}: entry not found in ${res.configPath}`);
      } else if (options.dryRun) {
        io.write(`[dry-run] Would remove entry from ${item.label}: ${res.configPath}`);
      } else {
        io.write(`Removed entry from ${item.label}: ${res.configPath}`);
      }
    }

    return { cancelled: false, results };
  } finally {
    if (ownsIo) {
      io.close();
    }
  }
}
