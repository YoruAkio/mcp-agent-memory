import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { parseCliOptions } from "./config";
import {
  buildServerEntry,
  detectInstalledClients,
  installForClient,
  installIntoConfigFile,
  removeCodexToml,
  resolveClientConfigPath,
  runInstallCommand,
  runUninstallCommand,
  uninstallForClient,
  uninstallFromConfigFile,
  upsertCodexToml,
} from "./installer";
import type { PromptIO } from "./installer";

const dirs: string[] = [];

async function mkTmpDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-memory-installer-"));
  dirs.push(dir);
  return dir;
}

function createMockIO(answers: string[]): { io: PromptIO; output: string[] } {
  const queue = [...answers];
  const output: string[] = [];
  return {
    output,
    io: {
      ask: async (question: string) => {
        output.push(question);
        return queue.shift() ?? "";
      },
      write: (line: string) => {
        output.push(line);
      },
      close: () => {},
    },
  };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("resolveClientConfigPath", () => {
  test("resolves paths for all 9 clients across platforms and env overrides", () => {
    const home = "/home/akio";

    expect(resolveClientConfigPath("antigravity", { homedir: home })).toBe(
      path.join(home, ".gemini", "config", "mcp_config.json"),
    );
    expect(resolveClientConfigPath("cursor", { homedir: home })).toBe(
      path.join(home, ".cursor", "mcp.json"),
    );
    expect(resolveClientConfigPath("windsurf", { homedir: home })).toBe(
      path.join(home, ".codeium", "windsurf", "mcp_config.json"),
    );
    expect(resolveClientConfigPath("gemini-cli", { homedir: home })).toBe(
      path.join(home, ".gemini", "settings.json"),
    );
    expect(resolveClientConfigPath("claude-code", { homedir: home, env: {} })).toBe(
      path.join(home, ".claude.json"),
    );
    expect(
      resolveClientConfigPath("claude-code", { homedir: home, env: { CLAUDE_CONFIG_DIR: "/cc" } }),
    ).toBe(path.join("/cc", ".claude.json"));
    expect(resolveClientConfigPath("codex", { homedir: home, env: {} })).toBe(
      path.join(home, ".codex", "config.toml"),
    );
    expect(resolveClientConfigPath("codex", { homedir: home, env: { CODEX_HOME: "/cx" } })).toBe(
      path.join("/cx", "config.toml"),
    );
    expect(resolveClientConfigPath("opencode", { homedir: home, platform: "win32", env: {} })).toBe(
      path.join(home, ".config", "opencode", "opencode.json"),
    );
    expect(
      resolveClientConfigPath("opencode", {
        homedir: home,
        platform: "linux",
        env: { XDG_CONFIG_HOME: "/xdg" },
      }),
    ).toBe(path.join("/xdg", "opencode", "opencode.json"));
    expect(
      resolveClientConfigPath("claude-desktop", {
        platform: "win32",
        homedir: home,
        env: { APPDATA: "C:\\Users\\Akio\\AppData\\Roaming" },
      }),
    ).toBe(path.join("C:\\Users\\Akio\\AppData\\Roaming", "Claude", "claude_desktop_config.json"));
    expect(
      resolveClientConfigPath("claude-desktop", {
        platform: "darwin",
        homedir: home,
        env: {},
      }),
    ).toBe(path.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"));
    expect(
      resolveClientConfigPath("vscode", {
        platform: "win32",
        homedir: home,
        env: { APPDATA: "C:\\Users\\Akio\\AppData\\Roaming" },
      }),
    ).toBe(path.join("C:\\Users\\Akio\\AppData\\Roaming", "Code", "User", "mcp.json"));
    expect(
      resolveClientConfigPath("vscode", {
        platform: "linux",
        homedir: home,
        env: { XDG_CONFIG_HOME: "/xdg" },
      }),
    ).toBe(path.join("/xdg", "Code", "User", "mcp.json"));
  });
});

describe("buildServerEntry", () => {
  test("builds bunx, npx, and local entries with forwarded flags", () => {
    expect(
      buildServerEntry({
        runner: "bunx",
        disableGlobal: true,
        warnThreshold: 80,
      }),
    ).toEqual({
      command: "bunx",
      args: ["@yoruakio/mcp-agent-memory", "--disable-global", "--warn-threshold", "80"],
    });

    expect(buildServerEntry({ runner: "npx" })).toEqual({
      command: "npx",
      args: ["-y", "@yoruakio/mcp-agent-memory"],
    });

    const local = buildServerEntry({
      runner: "local",
      localEntryPath: path.resolve("dist/index.js"),
    });
    expect(local.command).toBe("node");
    expect(local.args[0]).toContain("dist/index.js");
    expect(local.args[0]).not.toContain("\\");
  });
});

describe("client-specific config formats", () => {
  test("writes claude-code (mcpServers + type stdio), vscode (servers + type stdio), and opencode (mcp + local array)", async () => {
    const home = await mkTmpDir();
    const resolvePathOpts = { homedir: home, platform: "linux" as const, env: {} };
    const entry = buildServerEntry({ runner: "bunx" });

    // Seed existing keys to verify preservation
    const opencodePath = resolveClientConfigPath("opencode", resolvePathOpts);
    await fs.mkdir(path.dirname(opencodePath), { recursive: true });
    await fs.writeFile(
      opencodePath,
      JSON.stringify({ $schema: "https://opencode.ai/config.json", theme: "dark" }),
    );

    await installForClient("claude-code", entry, { resolvePathOpts });
    await installForClient("vscode", entry, { resolvePathOpts });
    await installForClient("opencode", entry, { resolvePathOpts });

    const cc = JSON.parse(
      await fs.readFile(resolveClientConfigPath("claude-code", resolvePathOpts), "utf-8"),
    );
    expect(cc.mcpServers["mcp-agent-memory"]).toEqual({
      type: "stdio",
      command: "bunx",
      args: ["@yoruakio/mcp-agent-memory"],
    });

    const vs = JSON.parse(
      await fs.readFile(resolveClientConfigPath("vscode", resolvePathOpts), "utf-8"),
    );
    expect(vs.servers["mcp-agent-memory"]).toEqual({
      type: "stdio",
      command: "bunx",
      args: ["@yoruakio/mcp-agent-memory"],
    });

    const oc = JSON.parse(await fs.readFile(opencodePath, "utf-8"));
    expect(oc.$schema).toBe("https://opencode.ai/config.json");
    expect(oc.theme).toBe("dark");
    expect(oc.mcp["mcp-agent-memory"]).toEqual({
      type: "local",
      command: ["bunx", "@yoruakio/mcp-agent-memory"],
      enabled: true,
    });

    await uninstallForClient("opencode", { resolvePathOpts });
    const ocAfter = JSON.parse(await fs.readFile(opencodePath, "utf-8"));
    expect(ocAfter.theme).toBe("dark");
    expect(ocAfter.mcp["mcp-agent-memory"]).toBeUndefined();
  });

  test("upserts and removes Codex TOML while preserving comments and other tables", () => {
    const initial = [
      "# User Codex config",
      'model = "o4-mini"',
      "",
      "[mcp_servers.other]",
      'command = "npx"',
      'args = ["-y", "other-mcp"]',
      "",
    ].join("\n");

    const entry1 = buildServerEntry({ runner: "bunx" });
    const added = upsertCodexToml(initial, entry1);
    expect(added).toContain("# User Codex config");
    expect(added).toContain("[mcp_servers.other]");
    expect(added).toContain("[mcp_servers.mcp-agent-memory]");
    expect(added).toContain('command = "bunx"');
    expect(added).toContain('args = ["@yoruakio/mcp-agent-memory"]');

    const entry2 = buildServerEntry({ runner: "npx", warnThreshold: 75 });
    const updated = upsertCodexToml(added, entry2);
    expect(updated.match(/\[mcp_servers\.mcp-agent-memory\]/g)?.length).toBe(1);
    expect(updated).toContain('command = "npx"');
    expect(updated).toContain('"--warn-threshold", "75"');
    expect(updated).toContain("[mcp_servers.other]");

    const removed = removeCodexToml(updated);
    expect(removed.removed).toBe(true);
    expect(removed.content).toContain("# User Codex config");
    expect(removed.content).toContain("[mcp_servers.other]");
    expect(removed.content).not.toContain("[mcp_servers.mcp-agent-memory]");

    const secondRemove = removeCodexToml(removed.content);
    expect(secondRemove.removed).toBe(false);
  });

  test("merges into existing standard mcpServers config and rejects malformed JSON", async () => {
    const root = await mkTmpDir();
    const cfgPath = path.join(root, "mcp_config.json");
    await fs.writeFile(
      cfgPath,
      JSON.stringify({
        theme: "dark",
        mcpServers: {
          "existing-server": { command: "npx", args: ["-y", "other"] },
        },
      }),
    );

    const entry = buildServerEntry({ runner: "bunx" });
    const res = await installIntoConfigFile(cfgPath, entry);
    expect(res.created).toBe(false);
    const parsed = JSON.parse(await fs.readFile(cfgPath, "utf-8"));
    expect(parsed.theme).toBe("dark");
    expect(parsed.mcpServers["existing-server"]).toBeTruthy();
    expect(parsed.mcpServers["mcp-agent-memory"]).toEqual(entry);

    const uninstallRes = await uninstallFromConfigFile(cfgPath);
    expect(uninstallRes.removed).toBe(true);
    const afterUninstall = JSON.parse(await fs.readFile(cfgPath, "utf-8"));
    expect(afterUninstall.mcpServers["existing-server"]).toBeTruthy();
    expect(afterUninstall.mcpServers["mcp-agent-memory"]).toBeUndefined();

    const brokenPath = path.join(root, "broken.json");
    await fs.writeFile(brokenPath, "{ broken json");
    await expect(installIntoConfigFile(brokenPath, entry)).rejects.toThrow("Invalid JSON");
  });

  test("dry-run makes no filesystem changes", async () => {
    const root = await mkTmpDir();
    const cfgPath = path.join(root, "mcp_config.json");
    const res = await installIntoConfigFile(cfgPath, buildServerEntry({ runner: "bunx" }), {
      dryRun: true,
    });
    expect(res.written).toBe(false);
    await expect(fs.access(cfgPath)).rejects.toThrow();
  });
});

describe("detectInstalledClients", () => {
  test("detects only clients whose config files or dirs exist", async () => {
    const home = await mkTmpDir();
    const resolvePathOpts = { homedir: home, platform: "linux" as const, env: {} };

    await fs.mkdir(path.join(home, ".codex"), { recursive: true });
    await fs.mkdir(path.join(home, ".config", "opencode"), { recursive: true });
    await fs.writeFile(path.join(home, ".claude.json"), "{}");

    const detected = await detectInstalledClients(resolvePathOpts);
    expect(detected).toEqual(["claude-code", "codex", "opencode"]);
  });
});

describe("interactive multi-select install and uninstall wizards", () => {
  test("installs into multiple clients (Antigravity JSON, Codex TOML, OpenCode JSON) in one pass", async () => {
    const home = await mkTmpDir();
    const resolvePathOpts = { homedir: home, platform: "linux" as const, env: {} };
    // 1=antigravity, 4=codex, 5=opencode; runner=1 (bunx); scope=1 (both); threshold=80; no pin; confirm=y
    const { io, output } = createMockIO(["1, 4, 5", "1", "1", "80", "", "y"]);

    const res = await runInstallCommand(parseCliOptions(["install"]), {
      io,
      isInteractive: true,
      resolvePathOpts,
    });

    expect(res.cancelled).toBe(false);
    expect(res.results).toHaveLength(3);

    const ag = JSON.parse(
      await fs.readFile(resolveClientConfigPath("antigravity", resolvePathOpts), "utf-8"),
    );
    expect(ag.mcpServers["mcp-agent-memory"].args).toContain("--warn-threshold");

    const codex = await fs.readFile(resolveClientConfigPath("codex", resolvePathOpts), "utf-8");
    expect(codex).toContain("[mcp_servers.mcp-agent-memory]");
    expect(codex).toContain('"--warn-threshold", "80"');

    const oc = JSON.parse(
      await fs.readFile(resolveClientConfigPath("opencode", resolvePathOpts), "utf-8"),
    );
    expect(oc.mcp["mcp-agent-memory"].type).toBe("local");
    expect(oc.mcp["mcp-agent-memory"].command).toContain("bunx");

    expect(output.some((line) => line.includes("Created Antigravity"))).toBe(true);
    expect(output.some((line) => line.includes("Created Codex CLI"))).toBe(true);
    expect(output.some((line) => line.includes("Created OpenCode"))).toBe(true);
  });

  test("uninstall wizard removes entry from selected client when confirmed", async () => {
    const home = await mkTmpDir();
    const resolvePathOpts = { homedir: home, platform: "linux" as const, env: {} };
    await installForClient("codex", buildServerEntry({ runner: "bunx" }), { resolvePathOpts });

    // Select codex by name, confirm y
    const { io } = createMockIO(["codex", "y"]);
    const res = await runUninstallCommand(parseCliOptions(["uninstall"]), {
      io,
      isInteractive: true,
      resolvePathOpts,
    });

    expect(res.cancelled).toBe(false);
    expect(res.results[0]?.removed).toBe(true);
    const after = await fs.readFile(resolveClientConfigPath("codex", resolvePathOpts), "utf-8");
    expect(after).not.toContain("[mcp_servers.mcp-agent-memory]");
  });

  test("install wizard makes no changes when user declines confirmation", async () => {
    const home = await mkTmpDir();
    const resolvePathOpts = { homedir: home, platform: "linux" as const, env: {} };
    const { io } = createMockIO(["1", "1", "1", "", "", "n"]);

    const res = await runInstallCommand(parseCliOptions(["install"]), {
      io,
      isInteractive: true,
      resolvePathOpts,
    });

    expect(res.cancelled).toBe(true);
    expect(res.results).toEqual([]);
    await expect(
      fs.access(resolveClientConfigPath("antigravity", resolvePathOpts)),
    ).rejects.toThrow();
  });
});
