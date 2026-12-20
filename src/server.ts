import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { RootsListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";

import pkg from "../package.json";
import { DEFAULT_WARN_THRESHOLD, defaultConfigDir, loadConfig } from "./config";
import type { AgentMemoryConfig } from "./config";
import { buildMemoryGuide } from "./instructions";
import { createMemoryStore } from "./memory";
import type { MemoryScope, MemoryStore } from "./memory";
import { renderMemoryBlocks } from "./prompt";
import { registerMemoryTools } from "./tools";

export const SERVER_NAME = "mcp-agent-memory";
export const SERVER_VERSION = pkg.version;

export type AgentMemoryServerOptions = {
  configDir?: string;
  projectDir?: string;
  disableGlobal?: boolean;
  warnThreshold?: number;
  warn?: (message: string) => void;
};

export type AgentMemoryServerHandle = {
  server: McpServer;
  close(): Promise<void>;
  getProjectDirectory(): string | undefined;
  store: MemoryStore;
  config: AgentMemoryConfig;
  warnThreshold: number;
};

function firstFileRootPath(roots: Array<{ uri: string }>): string | undefined {
  for (const root of roots) {
    if (!root.uri.startsWith("file://")) continue;
    try {
      return path.resolve(fileURLToPath(root.uri));
    } catch {
      // Ignore malformed file URIs and continue checking remaining roots.
    }
  }
  return undefined;
}

export async function createAgentMemoryServer(
  options: AgentMemoryServerOptions = {},
): Promise<AgentMemoryServerHandle> {
  const warn =
    options.warn ??
    ((message: string) => {
      console.error(`[${SERVER_NAME}] ${message}`);
    });

  const configDir = options.configDir ? path.resolve(options.configDir) : defaultConfigDir();
  const config = await loadConfig(configDir, warn);

  const disableGlobal =
    options.disableGlobal !== undefined
      ? options.disableGlobal
      : config.memory?.disable_global === true;

  const warnThreshold =
    options.warnThreshold ?? config.memory?.warn_threshold ?? DEFAULT_WARN_THRESHOLD;

  const explicitProjectDir = options.projectDir ? path.resolve(options.projectDir) : undefined;
  let activeProjectDir: string | undefined = explicitProjectDir;

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions: buildMemoryGuide(disableGlobal, warnThreshold),
    },
  );

  const store = createMemoryStore(() => activeProjectDir, { configDir, disableGlobal });
  await store.ensureSeed();
  registerMemoryTools(server, store, {
    disableGlobal,
    warnThreshold,
    hasDefaultProjectDir: () => Boolean(activeProjectDir),
  });

  server.registerResource(
    "memory-context",
    "memory://context",
    {
      title: "Rendered memory blocks",
      description: "All active memory blocks rendered as structured XML with line numbers and budget status.",
      mimeType: "text/plain",
    },
    async (uri) => {
      const blocks = await store.listBlocks("all");
      const rendered = renderMemoryBlocks(blocks, { disableGlobal, warnThreshold });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: rendered || "No memory blocks found.",
          },
        ],
      };
    },
  );

  server.registerResource(
    "memory-block",
    new ResourceTemplate("memory://{scope}/{label}", {
      list: async () => {
        const blocks = await store.listBlocks("all");
        return {
          resources: blocks.map((b) => ({
            uri: `memory://${b.scope}/${b.label}`,
            name: `${b.scope}:${b.label}`,
            description: b.description,
            mimeType: "text/markdown",
          })),
        };
      },
    }),
    {
      title: "Memory block",
      description: "Read a single memory block by scope and label.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const rawScope = String(variables.scope ?? "");
      const label = String(variables.label ?? "");
      if (rawScope !== "global" && rawScope !== "project") {
        throw new Error(`Invalid memory scope: "${rawScope}". Expected "global" or "project".`);
      }
      const block = await store.getBlock(rawScope as MemoryScope, label);
      const text = [
        `${block.scope}:${block.label}`,
        `chars=${block.value.length}/${block.limit} read_only=${block.readOnly}`,
        `last_modified=${block.lastModified.toISOString()}`,
        block.description,
        "",
        block.value,
      ].join("\n");
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text,
          },
        ],
      };
    },
  );

  server.registerPrompt(
    "memory_context",
    {
      title: "Load memory context",
      description: "Load all current memory blocks rendered with budget status.",
    },
    async () => {
      const blocks = await store.listBlocks("all");
      const rendered = renderMemoryBlocks(blocks, { disableGlobal, warnThreshold });
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: rendered || "No memory blocks found.",
            },
          },
        ],
      };
    },
  );

  async function refreshProjectDirFromRoots(): Promise<void> {
    if (explicitProjectDir) return;
    if (!server.server.getClientCapabilities()?.roots) return;

    try {
      const result = await server.server.listRoots();
      const nextDir = firstFileRootPath(result.roots);
      if (nextDir && nextDir !== activeProjectDir) {
        activeProjectDir = nextDir;
        await store.ensureSeed();
      }
    } catch (error) {
      warn(`Could not refresh project directory from client roots: ${String(error)}`);
    }
  }

  if (!explicitProjectDir) {
    server.server.oninitialized = () => {
      void refreshProjectDirFromRoots();
    };
    server.server.setNotificationHandler(RootsListChangedNotificationSchema, async () => {
      await refreshProjectDirFromRoots();
    });
  }

  return {
    server,
    close: () => server.close(),
    getProjectDirectory: () => activeProjectDir,
    store,
    config,
    warnThreshold,
  };
}
