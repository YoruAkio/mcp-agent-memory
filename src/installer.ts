import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline/promises";

import { DEFAULT_WARN_THRESHOLD, PACKAGE_NAME } from "./config";
import type { CliOptions, ClientId, InstallTarget, RunnerId } from "./config";
import { atomicWriteFile } from "./frontmatter";

export const DEFAULT_SERVER_KEY = "mcp-agent-memory";

export const ALL_CLIENTS: readonly ClientId[] = ["antigravity", "claude", "cursor"];

const CLIENT_LABELS: Record<ClientId, string> = {
  antigravity: "Antigravity",
  claude: "Claude Desktop",
  cursor: "Cursor",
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

  if (client === "antigravity") {
    return path.join(home, ".gemini", "config", "mcp_config.json");
  }

  if (client === "cursor") {
    return path.join(home, ".cursor", "mcp.json");
  }

  // Claude Desktop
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

export type InstallFileResult = {
  configPath: string;
  entry: ServerEntry;
  created: boolean;
  written: boolean;
};

export async function installIntoConfigFile(
  configPath: string,
  entry: ServerEntry,
  opts?: { dryRun?: boolean; serverKey?: string },
): Promise<InstallFileResult> {
  const serverKey = opts?.serverKey ?? DEFAULT_SERVER_KEY;
  const dryRun = opts?.dryRun === true;
  const { exists, data } = await readJsonConfigObject(configPath);

  const existingServers = data.mcpServers;
  if (
    existingServers !== undefined &&
    (!existingServers || typeof existingServers !== "object" || Array.isArray(existingServers))
  ) {
    throw new Error(`Expected "mcpServers" in ${configPath} to be a JSON object.`);
  }

  const nextData: Record<string, unknown> = {
    ...data,
    mcpServers: {
      ...((existingServers as Record<string, unknown> | undefined) ?? {}),
      [serverKey]: entry,
    },
  };

  if (!dryRun) {
    await fs.mkdir(path.dirname(configPath), { recursive: true });
    await atomicWriteFile(configPath, `${JSON.stringify(nextData, null, 2)}\n`);
  }

  return {
    configPath,
    entry,
    created: !exists,
    written: !dryRun,
  };
}

export type UninstallFileResult = {
  configPath: string;
  removed: boolean;
  written: boolean;
};

export async function uninstallFromConfigFile(
  configPath: string,
  opts?: { dryRun?: boolean; serverKey?: string },
): Promise<UninstallFileResult> {
  const serverKey = opts?.serverKey ?? DEFAULT_SERVER_KEY;
  const dryRun = opts?.dryRun === true;
  const { exists, data } = await readJsonConfigObject(configPath);

  if (!exists) {
    return { configPath, removed: false, written: false };
  }

  const existingServers = data.mcpServers;
  if (!existingServers || typeof existingServers !== "object" || Array.isArray(existingServers)) {
    return { configPath, removed: false, written: false };
  }

  const serversMap = { ...(existingServers as Record<string, unknown>) };
  if (!(serverKey in serversMap)) {
    return { configPath, removed: false, written: false };
  }

  delete serversMap[serverKey];
  const nextData: Record<string, unknown> = {
    ...data,
    mcpServers: serversMap,
  };

  if (!dryRun) {
    await atomicWriteFile(configPath, `${JSON.stringify(nextData, null, 2)}\n`);
  }

  return {
    configPath,
    removed: true,
    written: !dryRun,
  };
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

function expandTargets(target: InstallTarget): ClientId[] {
  return target === "all" ? [...ALL_CLIENTS] : [target];
}

function targetPathsFor(
  target: InstallTarget,
  resolvePathOpts?: ResolvePathOptions,
): Array<{ label: string; configPath: string }> {
  return expandTargets(target).map((client) => ({
    label: CLIENT_LABELS[client],
    configPath: resolveClientConfigPath(client, resolvePathOpts),
  }));
}

async function promptChoice(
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

export async function runInstallCommand(
  options: CliOptions,
  deps: InstallerDeps = {},
): Promise<{ cancelled: boolean; results: InstallFileResult[] }> {
  const ownsIo = !deps.io;
  const isInteractive = deps.isInteractive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const io = deps.io ?? createTerminalPromptIO();

  const shouldPrompt =
    !options.configPath &&
    !options.target &&
    !options.yes &&
    isInteractive;

  try {
    let targetPaths: Array<{ label: string; configPath: string }>;
    let runner: RunnerId = options.runner ?? "bunx";
    let disableGlobal = options.disableGlobal === true;
    let warnThreshold = options.warnThreshold;
    let projectDir = options.projectDir;

    if (shouldPrompt) {
      io.write(`${PACKAGE_NAME} installer`);
      io.write("");
      io.write("Select MCP client:");
      ALL_CLIENTS.forEach((client, index) => {
        const cfgPath = resolveClientConfigPath(client, deps.resolvePathOpts);
        io.write(`  ${index + 1}. ${CLIENT_LABELS[client]} (${cfgPath})`);
      });
      io.write("  4. All of the above");

      const targetIndex = await promptChoice(
        io,
        "Client [1]: ",
        ["antigravity", "claude", "cursor", "all"],
        0,
      );
      const selectedTarget = (["antigravity", "claude", "cursor", "all"] as const)[targetIndex]!;
      targetPaths = targetPathsFor(selectedTarget, deps.resolvePathOpts);

      if (!options.runner) {
        io.write("");
        io.write("Select runner:");
        io.write("  1. bunx (default, fast single-file runner)");
        io.write("  2. npx (Node.js fallback)");
        io.write("  3. local build (node <path-to-dist/index.js>)");
        const runnerIndex = await promptChoice(io, "Runner [1]: ", ["bunx", "npx", "local"], 0);
        runner = (["bunx", "npx", "local"] as const)[runnerIndex]!;
      }

      if (options.disableGlobal === undefined) {
        io.write("");
        io.write("Select memory scope:");
        io.write("  1. Global + Project (default)");
        io.write("  2. Project-only (--disable-global)");
        const scopeIndex = await promptChoice(io, "Scope [1]: ", ["both", "project"], 0);
        disableGlobal = scopeIndex === 1;
      }

      if (options.warnThreshold === undefined) {
        io.write("");
        warnThreshold = await promptWarnThreshold(io, DEFAULT_WARN_THRESHOLD);
      }

      if (options.projectDir === undefined) {
        const rawProjectDir = (
          await io.ask("Pin project directory (optional, blank to follow MCP roots): ")
        ).trim();
        if (rawProjectDir.length > 0) {
          projectDir = path.resolve(rawProjectDir);
        }
      }
    } else if (options.configPath) {
      targetPaths = [{ label: "Custom config", configPath: options.configPath }];
    } else if (options.target) {
      targetPaths = targetPathsFor(options.target, deps.resolvePathOpts);
    } else {
      throw new Error(
        "No target specified in non-interactive mode. Pass antigravity, claude, cursor, all, or --config-path <path>.",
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
      io.write(
        JSON.stringify({ mcpServers: { [DEFAULT_SERVER_KEY]: entry } }, null, 2),
      );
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
      io.write(
        JSON.stringify({ mcpServers: { [DEFAULT_SERVER_KEY]: entry } }, null, 2),
      );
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
    !options.target &&
    !options.yes &&
    isInteractive;

  try {
    let targetPaths: Array<{ label: string; configPath: string }>;
    if (shouldPrompt) {
      io.write(`${PACKAGE_NAME} uninstaller`);
      io.write("");
      io.write("Select MCP client to remove from:");
      ALL_CLIENTS.forEach((client, index) => {
        const cfgPath = resolveClientConfigPath(client, deps.resolvePathOpts);
        io.write(`  ${index + 1}. ${CLIENT_LABELS[client]} (${cfgPath})`);
      });
      io.write("  4. All of the above");

      const targetIndex = await promptChoice(
        io,
        "Client [1]: ",
        ["antigravity", "claude", "cursor", "all"],
        0,
      );
      const selectedTarget = (["antigravity", "claude", "cursor", "all"] as const)[targetIndex]!;
      targetPaths = targetPathsFor(selectedTarget, deps.resolvePathOpts);

      const confirm = await io.ask("Remove mcp-agent-memory entry? [Y/n]: ");
      if (!isAffirmative(confirm)) {
        io.write("Cancelled. No files were modified.");
        return { cancelled: true, results: [] };
      }
    } else if (options.configPath) {
      targetPaths = [{ label: "Custom config", configPath: options.configPath }];
    } else if (options.target) {
      targetPaths = targetPathsFor(options.target, deps.resolvePathOpts);
    } else {
      throw new Error(
        "No target specified in non-interactive mode. Pass antigravity, claude, cursor, all, or --config-path <path>.",
      );
    }

    const results: UninstallFileResult[] = [];
    for (const item of targetPaths) {
      const res = await uninstallFromConfigFile(item.configPath, {
        dryRun: options.dryRun,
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
