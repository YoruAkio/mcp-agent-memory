import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { z } from "zod";

export const PACKAGE_NAME = "@yoruakio/mcp-agent-memory";
export const DEFAULT_WARN_THRESHOLD = 85;

export type CliCommand = "serve" | "install" | "uninstall";

export type ClientId =
  | "antigravity"
  | "claude-desktop"
  | "claude-code"
  | "codex"
  | "opencode"
  | "cursor"
  | "windsurf"
  | "gemini-cli"
  | "vscode";

export type InstallTarget = ClientId | "detected" | "all";
export type RunnerId = "bunx" | "npx" | "local";

const TARGET_ALIASES: Record<string, InstallTarget> = {
  antigravity: "antigravity",
  "claude-desktop": "claude-desktop",
  claude: "claude-desktop",
  "claude-code": "claude-code",
  codex: "codex",
  opencode: "opencode",
  cursor: "cursor",
  windsurf: "windsurf",
  "gemini-cli": "gemini-cli",
  gemini: "gemini-cli",
  vscode: "vscode",
  detected: "detected",
  all: "all",
};

const VALID_TARGET_LIST =
  "antigravity, claude-desktop (claude), claude-code, codex, opencode, cursor, windsurf, gemini-cli (gemini), vscode, detected, all";

const VALID_RUNNERS = new Set<string>(["bunx", "npx", "local"]);

const ConfigSchema = z.looseObject({
  memory: z
    .looseObject({
      disable_global: z.boolean().optional(),
      warn_threshold: z.number().finite().min(1).max(100).optional(),
    })
    .optional(),
});

export type AgentMemoryConfig = z.infer<typeof ConfigSchema>;

export function defaultConfigDir(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromEnv = env.MCP_AGENT_MEMORY_CONFIG_DIR?.trim();
  return fromEnv ? path.resolve(fromEnv) : path.join(os.homedir(), ".config", "mcp-agent-memory");
}

export async function loadConfig(
  configDir?: string,
  warn?: (message: string) => void,
): Promise<AgentMemoryConfig> {
  const dir = configDir ?? defaultConfigDir();
  const configPath = path.join(dir, "agent-memory.json");
  let config: unknown;
  try {
    const raw = await fs.readFile(configPath, "utf-8");
    config = z.looseObject({}).parse(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      warn?.(`Ignoring unreadable or invalid config at ${configPath}; using defaults with global memory enabled.`);
    }
    return {};
  }

  // Keep memory validation outside the legacy file/object fallback above.
  const parsed = ConfigSchema.safeParse(config);
  if (!parsed.success) {
    throw new Error(
      `Invalid memory settings in ${configPath}: ${parsed.error.message}`,
      { cause: parsed.error },
    );
  }
  return parsed.data;
}

export type CliOptions = {
  command: CliCommand;
  targets: InstallTarget[];
  runner?: RunnerId;
  configPath?: string;
  configDir?: string;
  projectDir?: string;
  disableGlobal?: boolean;
  warnThreshold?: number;
  dryRun: boolean;
  yes: boolean;
  help: boolean;
  version: boolean;
};

function requireArgValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

function parseBoolEnv(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  return undefined;
}

function parseWarnThreshold(raw: string, source: string): number {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error(`Invalid ${source}: expected a number between 1 and 100.`);
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 1 || value > 100) {
    throw new Error(`Invalid ${source} "${raw}": expected a number between 1 and 100.`);
  }
  return value;
}

function parseRunner(raw: string): RunnerId {
  const normalized = raw.trim().toLowerCase();
  if (!VALID_RUNNERS.has(normalized)) {
    throw new Error(`Invalid --runner "${raw}": expected bunx, npx, or local.`);
  }
  return normalized as RunnerId;
}

export function normalizeTarget(raw: string): InstallTarget | undefined {
  return TARGET_ALIASES[raw.trim().toLowerCase()];
}

function parseTargetsArg(raw: string): InstallTarget[] {
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return [];

  const result: InstallTarget[] = [];
  for (const part of parts) {
    const normalized = normalizeTarget(part);
    if (!normalized) {
      throw new Error(`Unknown target "${part}". Valid targets: ${VALID_TARGET_LIST}.`);
    }
    if (!result.includes(normalized)) {
      result.push(normalized);
    }
  }
  return result;
}

export function parseCliOptions(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): CliOptions {
  const options: CliOptions = {
    command: "serve",
    targets: [],
    dryRun: false,
    yes: false,
    help: false,
    version: false,
  };

  const envConfigDir = env.MCP_AGENT_MEMORY_CONFIG_DIR?.trim();
  if (envConfigDir) options.configDir = path.resolve(envConfigDir);

  const envProjectDir = env.MCP_AGENT_MEMORY_PROJECT_DIR?.trim();
  if (envProjectDir) options.projectDir = path.resolve(envProjectDir);

  const envDisableGlobal = parseBoolEnv(env.MCP_AGENT_MEMORY_DISABLE_GLOBAL);
  if (envDisableGlobal === true) options.disableGlobal = true;
  if (envDisableGlobal === false) options.disableGlobal = false;

  const envWarnThreshold = env.MCP_AGENT_MEMORY_WARN_THRESHOLD;
  if (envWarnThreshold !== undefined && envWarnThreshold.trim().length > 0) {
    options.warnThreshold = parseWarnThreshold(
      envWarnThreshold,
      "MCP_AGENT_MEMORY_WARN_THRESHOLD",
    );
  }

  let startIndex = 0;
  const first = argv[0];
  if (first === "install" || first === "uninstall") {
    options.command = first;
    startIndex = 1;
    while (startIndex < argv.length) {
      const token = argv[startIndex];
      if (!token || token.startsWith("-")) break;
      for (const t of parseTargetsArg(token)) {
        if (!options.targets.includes(t)) {
          options.targets.push(t);
        }
      }
      startIndex++;
    }
  }

  for (let i = startIndex; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--version" || arg === "-v") {
      options.version = true;
    } else if (arg === "--yes" || arg === "-y") {
      options.yes = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--local") {
      options.runner = "local";
    } else if (arg === "--runner") {
      options.runner = parseRunner(requireArgValue(argv, i, arg));
      i++;
    } else if (arg?.startsWith("--runner=")) {
      options.runner = parseRunner(arg.slice("--runner=".length));
    } else if (arg === "--config-path") {
      options.configPath = path.resolve(requireArgValue(argv, i, arg));
      i++;
    } else if (arg?.startsWith("--config-path=")) {
      options.configPath = path.resolve(arg.slice("--config-path=".length));
    } else if (arg === "--config-dir") {
      options.configDir = path.resolve(requireArgValue(argv, i, arg));
      i++;
    } else if (arg?.startsWith("--config-dir=")) {
      options.configDir = path.resolve(arg.slice("--config-dir=".length));
    } else if (arg === "--project-dir") {
      options.projectDir = path.resolve(requireArgValue(argv, i, arg));
      i++;
    } else if (arg?.startsWith("--project-dir=")) {
      options.projectDir = path.resolve(arg.slice("--project-dir=".length));
    } else if (arg === "--warn-threshold") {
      options.warnThreshold = parseWarnThreshold(
        requireArgValue(argv, i, arg),
        "--warn-threshold",
      );
      i++;
    } else if (arg?.startsWith("--warn-threshold=")) {
      options.warnThreshold = parseWarnThreshold(
        arg.slice("--warn-threshold=".length),
        "--warn-threshold",
      );
    } else if (arg === "--disable-global") {
      options.disableGlobal = true;
    } else if (arg) {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return options;
}

export function formatHelpText(): string {
  return [
    `${PACKAGE_NAME} - Local stdio MCP server for persistent markdown memory blocks`,
    "",
    "Usage:",
    `  bunx ${PACKAGE_NAME} install [targets...] [options]`,
    `  bunx ${PACKAGE_NAME} uninstall [targets...] [options]`,
    `  bunx ${PACKAGE_NAME} [server options]`,
    "",
    "Commands:",
    "  install [targets...]       Add mcp-agent-memory to one or more MCP clients (interactive if omitted)",
    "  uninstall [targets...]     Remove mcp-agent-memory from one or more MCP clients",
    "",
    "Supported targets:",
    `  ${VALID_TARGET_LIST}`,
    "  (Pass multiple space-separated or comma-separated targets, e.g. install claude-code codex opencode)",
    "",
    "Install/uninstall options:",
    "  --runner <bunx|npx|local>  Launcher written to config (default: bunx)",
    "  --local                    Shorthand for --runner local (uses this local dist/index.js)",
    "  --config-path <path>       Write to a custom MCP config file (.json or .toml)",
    "  --dry-run                  Preview changes without writing files",
    "  -y, --yes                  Skip interactive confirmation",
    "",
    "Server options (also forwarded by install):",
    "  --config-dir <path>        Global config/memory dir (default: ~/.config/mcp-agent-memory)",
    "  --project-dir <path>       Pin default project directory for project-scoped blocks",
    "  --disable-global           Disable global memory scope (project-only mode)",
    `  --warn-threshold <1-100>   High-budget compaction warning threshold % (default: ${DEFAULT_WARN_THRESHOLD})`,
    "  -h, --help                 Show this help message",
    "  -v, --version              Show version",
    "",
    "Environment variables:",
    "  MCP_AGENT_MEMORY_CONFIG_DIR      Same as --config-dir",
    "  MCP_AGENT_MEMORY_PROJECT_DIR     Same as --project-dir",
    "  MCP_AGENT_MEMORY_DISABLE_GLOBAL  true/false",
    "  MCP_AGENT_MEMORY_WARN_THRESHOLD  Same as --warn-threshold (1-100)",
  ].join("\n");
}
