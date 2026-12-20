import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createAgentMemoryServer } from "./server";

const dirs: string[] = [];

async function mkEnv() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-memory-server-"));
  dirs.push(root);
  return {
    root,
    configDir: path.join(root, "config"),
    projectDir: path.join(root, "project"),
  };
}

function firstText(result: { content: Array<{ type: string; text?: string }> }): string {
  const block = result.content[0];
  return block?.type === "text" && typeof block.text === "string" ? block.text : "";
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("MCP server (InMemoryTransport)", () => {
  test("exposes memory-only tools, resources, and prompt with budget nudges", async () => {
    const env = await mkEnv();
    const handle = await createAgentMemoryServer({
      configDir: env.configDir,
      projectDir: env.projectDir,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "1.0.0" });

    await handle.server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name).sort()).toEqual([
        "memory_get",
        "memory_list",
        "memory_oversized",
        "memory_replace",
        "memory_set",
      ]);

      const listRes = await client.callTool({ name: "memory_list", arguments: {} });
      expect(firstText(listRes as never)).toContain("global:persona");
      expect(firstText(listRes as never)).toContain("global:human");
      expect(firstText(listRes as never)).toContain("project:project");

      // High-budget test: 88 / 100 chars (>= 85% default warnThreshold, under 100%).
      const highSetRes = await client.callTool({
        name: "memory_set",
        arguments: {
          scope: "project",
          label: "project",
          value: "a".repeat(88),
          limit: 100,
        },
      });
      expect(firstText(highSetRes as never)).toContain("HIGH BUDGET");

      const highGetRes = await client.callTool({
        name: "memory_get",
        arguments: { label: "project" },
      });
      expect(firstText(highGetRes as never)).toContain("budget_warning=HIGH BUDGET");

      const highListRes = await client.callTool({ name: "memory_list", arguments: {} });
      expect(firstText(highListRes as never)).toContain("[HIGH BUDGET 88%]");
      expect(firstText(highListRes as never)).toContain("Compact them with memory_get + memory_replace");

      const highContextRes = await client.readResource({ uri: "memory://context" });
      expect((highContextRes.contents[0] as { text: string }).text).toContain("budget_status=high (88%)");
      expect((highContextRes.contents[0] as { text: string }).text).toContain("HIGH BUDGET");

      // Default memory_oversized threshold uses warnThreshold (85%).
      const highOversizedRes = await client.callTool({
        name: "memory_oversized",
        arguments: {},
      });
      expect(firstText(highOversizedRes as never)).toContain("project:project");
      expect(firstText(highOversizedRes as never)).toContain("Action: compact matching blocks");

      // Over-budget test via memory_replace.
      const replaceRes = await client.callTool({
        name: "memory_replace",
        arguments: {
          scope: "project",
          label: "project",
          oldText: "a".repeat(88),
          newText: "b".repeat(110),
        },
      });
      expect(firstText(replaceRes as never)).toContain("OVER BUDGET");

      const overListRes = await client.callTool({ name: "memory_list", arguments: {} });
      expect(firstText(overListRes as never)).toContain("[OVER BUDGET +10 chars]");

      const overOversizedRes = await client.callTool({
        name: "memory_oversized",
        arguments: { threshold: 90 },
      });
      expect(firstText(overOversizedRes as never)).toContain("project:project");
      expect(firstText(overOversizedRes as never)).not.toContain("b".repeat(20));

      const errorRes = await client.callTool({
        name: "memory_get",
        arguments: { label: "does-not-exist" },
      });
      expect(errorRes.isError).toBe(true);

      const contextResource = await client.readResource({ uri: "memory://context" });
      expect((contextResource.contents[0] as { text: string }).text).toContain("budget_status=over (110%)");
      expect((contextResource.contents[0] as { text: string }).text).toContain("OVER BUDGET");

      const blockResource = await client.readResource({ uri: "memory://project/project" });
      expect((blockResource.contents[0] as { text: string }).text).toContain("b".repeat(110));

      const listedResources = await client.listResources();
      expect(listedResources.resources.map((r) => r.uri)).toContain("memory://context");
      expect(listedResources.resources.map((r) => r.uri)).toContain("memory://project/project");

      const prompt = await client.getPrompt({ name: "memory_context" });
      expect((prompt.messages[0]?.content as { text: string }).text).toContain("OVER BUDGET");

      const instructions = client.getInstructions();
      expect(instructions).toContain("<agent_memory_guide>");
      expect(instructions).toContain("85%");
    } finally {
      await client.close();
      await handle.close();
    }
  });

  test("honors custom warnThreshold", async () => {
    const env = await mkEnv();
    const handle = await createAgentMemoryServer({
      configDir: env.configDir,
      projectDir: env.projectDir,
      warnThreshold: 50,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "1.0.0" });

    await handle.server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const setRes = await client.callTool({
        name: "memory_set",
        arguments: {
          scope: "project",
          label: "project",
          value: "x".repeat(50),
          limit: 100,
        },
      });
      expect(firstText(setRes as never)).toContain("HIGH BUDGET (50%");
      expect(client.getInstructions()).toContain("50%");
    } finally {
      await client.close();
      await handle.close();
    }
  });

  test("respects disableGlobal mode", async () => {
    const env = await mkEnv();
    const handle = await createAgentMemoryServer({
      configDir: env.configDir,
      projectDir: env.projectDir,
      disableGlobal: true,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "1.0.0" });

    await handle.server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const listRes = await client.callTool({ name: "memory_list", arguments: {} });
      expect(firstText(listRes as never)).toContain("project:project");
      expect(firstText(listRes as never)).not.toContain("global:");
      expect(client.getInstructions()).toContain("Only project scope is enabled");
    } finally {
      await client.close();
      await handle.close();
    }
  });

  test("supports multi-workspace projectDir without touching process.cwd()", async () => {
    const env = await mkEnv();
    const repoA = path.join(env.root, "repo-a");
    const repoB = path.join(env.root, "repo-b");
    const cwdMarker = path.join(process.cwd(), ".agent-memory");
    const hadCwdMarker = await fs
      .access(cwdMarker)
      .then(() => true)
      .catch(() => false);

    const handle = await createAgentMemoryServer({
      configDir: env.configDir,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "1.0.0" });

    await handle.server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      expect(handle.getProjectDirectory()).toBeUndefined();
      if (!hadCwdMarker) {
        await expect(fs.access(cwdMarker)).rejects.toThrow();
      }

      const listGlobalOnly = await client.callTool({ name: "memory_list", arguments: {} });
      expect(firstText(listGlobalOnly as never)).toContain("global:persona");
      expect(firstText(listGlobalOnly as never)).toContain("global:human");
      expect(firstText(listGlobalOnly as never)).not.toContain("project:");

      const getHuman = await client.callTool({
        name: "memory_get",
        arguments: { label: "human" },
      });
      expect(firstText(getHuman as never)).toContain("global:human");

      const missingDirErr = await client.callTool({
        name: "memory_set",
        arguments: { scope: "project", label: "project", value: "x" },
      });
      expect(missingDirErr.isError).toBe(true);
      expect(firstText(missingDirErr as never)).toContain("projectDir");

      await client.callTool({
        name: "memory_set",
        arguments: {
          scope: "project",
          label: "project",
          value: "Repo A notes",
          projectDir: repoA,
        },
      });
      await client.callTool({
        name: "memory_set",
        arguments: {
          scope: "project",
          label: "project",
          value: "Repo B notes",
          projectDir: repoB,
        },
      });

      const getA = await client.callTool({
        name: "memory_get",
        arguments: { label: "project", projectDir: repoA },
      });
      const getB = await client.callTool({
        name: "memory_get",
        arguments: { label: "project", projectDir: repoB },
      });
      expect(firstText(getA as never)).toContain("Repo A notes");
      expect(firstText(getB as never)).toContain("Repo B notes");
      expect(
        await fs.readFile(path.join(repoA, ".agent-memory", "memory", ".gitignore"), "utf-8"),
      ).toBe("*\n");
      expect(
        await fs.readFile(path.join(repoB, ".agent-memory", "memory", ".gitignore"), "utf-8"),
      ).toBe("*\n");
    } finally {
      await client.close();
      await handle.close();
    }
  });
});

describe("MCP server (StdioClientTransport)", () => {
  test("spawns built dist/index.js over stdio with clean JSON-RPC framing", async () => {
    const env = await mkEnv();
    const distPath = path.resolve(import.meta.dir, "..", "dist", "index.js");

    const transport = new StdioClientTransport({
      command: "node",
      args: [
        distPath,
        "--config-dir",
        env.configDir,
        "--project-dir",
        env.projectDir,
        "--warn-threshold",
        "80",
      ],
    });
    const client = new Client({ name: "stdio-smoke-client", version: "1.0.0" });

    await client.connect(transport);
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name).sort()).toEqual([
        "memory_get",
        "memory_list",
        "memory_oversized",
        "memory_replace",
        "memory_set",
      ]);

      const setRes = await client.callTool({
        name: "memory_set",
        arguments: {
          scope: "global",
          label: "human",
          value: "x".repeat(85),
          limit: 100,
        },
      });
      expect(firstText(setRes as never)).toContain("HIGH BUDGET (85%");
    } finally {
      await client.close();
    }
  });
});
