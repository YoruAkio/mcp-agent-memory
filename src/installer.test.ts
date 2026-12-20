import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { parseCliOptions } from "./config";
import {
  buildServerEntry,
  installIntoConfigFile,
  resolveClientConfigPath,
  runInstallCommand,
  runUninstallCommand,
  uninstallFromConfigFile,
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
  test("resolves paths for antigravity, cursor, and claude across platforms", () => {
    const home = "/home/akio";
    expect(resolveClientConfigPath("antigravity", { homedir: home })).toBe(
      path.join(home, ".gemini", "config", "mcp_config.json"),
    );
    expect(resolveClientConfigPath("cursor", { homedir: home })).toBe(
      path.join(home, ".cursor", "mcp.json"),
    );
    expect(
      resolveClientConfigPath("claude", {
        platform: "win32",
        homedir: home,
        env: { APPDATA: "C:\\Users\\Akio\\AppData\\Roaming" },
      }),
    ).toBe(path.join("C:\\Users\\Akio\\AppData\\Roaming", "Claude", "claude_desktop_config.json"));
    expect(
      resolveClientConfigPath("claude", {
        platform: "darwin",
        homedir: home,
        env: {},
      }),
    ).toBe(path.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"));
    expect(
      resolveClientConfigPath("claude", {
        platform: "linux",
        homedir: home,
        env: { XDG_CONFIG_HOME: "/xdg" },
      }),
    ).toBe(path.join("/xdg", "Claude", "claude_desktop_config.json"));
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

describe("installIntoConfigFile and uninstallFromConfigFile", () => {
  test("creates missing directories and config file", async () => {
    const root = await mkTmpDir();
    const cfgPath = path.join(root, "nested", "dir", "mcp_config.json");
    const entry = buildServerEntry({ runner: "bunx" });

    const res = await installIntoConfigFile(cfgPath, entry);
    expect(res.created).toBe(true);
    expect(res.written).toBe(true);

    const parsed = JSON.parse(await fs.readFile(cfgPath, "utf-8"));
    expect(parsed).toEqual({ mcpServers: { "mcp-agent-memory": entry } });
  });

  test("merges into existing config preserving sibling servers and top-level keys", async () => {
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
    expect(parsed.mcpServers["existing-server"]).toEqual({
      command: "npx",
      args: ["-y", "other"],
    });
    expect(parsed.mcpServers["mcp-agent-memory"]).toEqual(entry);

    const uninstallRes = await uninstallFromConfigFile(cfgPath);
    expect(uninstallRes.removed).toBe(true);
    expect(uninstallRes.written).toBe(true);

    const afterUninstall = JSON.parse(await fs.readFile(cfgPath, "utf-8"));
    expect(afterUninstall.theme).toBe("dark");
    expect(afterUninstall.mcpServers["existing-server"]).toEqual({
      command: "npx",
      args: ["-y", "other"],
    });
    expect(afterUninstall.mcpServers["mcp-agent-memory"]).toBeUndefined();
  });

  test("rejects malformed JSON without overwriting", async () => {
    const root = await mkTmpDir();
    const cfgPath = path.join(root, "mcp_config.json");
    await fs.writeFile(cfgPath, "{ broken json");

    await expect(
      installIntoConfigFile(cfgPath, buildServerEntry({ runner: "bunx" })),
    ).rejects.toThrow("Invalid JSON");
    expect(await fs.readFile(cfgPath, "utf-8")).toBe("{ broken json");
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

describe("interactive install and uninstall wizards", () => {
  test("install wizard writes selected options when confirmed", async () => {
    const home = await mkTmpDir();
    // Choices: 1=antigravity, 2=npx, 2=project-only, 75=warnThreshold, blank=no pin, y=confirm
    const { io, output } = createMockIO(["1", "2", "2", "75", "", "y"]);
    const options = parseCliOptions(["install"]);

    const res = await runInstallCommand(options, {
      io,
      isInteractive: true,
      resolvePathOpts: { homedir: home, platform: "win32", env: {} },
    });

    expect(res.cancelled).toBe(false);
    expect(res.results).toHaveLength(1);
    const writtenPath = path.join(home, ".gemini", "config", "mcp_config.json");
    const parsed = JSON.parse(await fs.readFile(writtenPath, "utf-8"));
    expect(parsed.mcpServers["mcp-agent-memory"]).toEqual({
      command: "npx",
      args: ["-y", "@yoruakio/mcp-agent-memory", "--disable-global", "--warn-threshold", "75"],
    });
    expect(output.some((line) => line.includes("Created Antigravity"))).toBe(true);
  });

  test("install wizard makes no changes when user declines confirmation", async () => {
    const home = await mkTmpDir();
    const { io } = createMockIO(["1", "1", "1", "", "", "n"]);
    const options = parseCliOptions(["install"]);

    const res = await runInstallCommand(options, {
      io,
      isInteractive: true,
      resolvePathOpts: { homedir: home },
    });

    expect(res.cancelled).toBe(true);
    expect(res.results).toEqual([]);
    await expect(
      fs.access(path.join(home, ".gemini", "config", "mcp_config.json")),
    ).rejects.toThrow();
  });

  test("uninstall wizard removes entry when confirmed", async () => {
    const home = await mkTmpDir();
    const cfgPath = path.join(home, ".cursor", "mcp.json");
    await installIntoConfigFile(cfgPath, buildServerEntry({ runner: "bunx" }));

    // 3=cursor, y=confirm
    const { io } = createMockIO(["3", "y"]);
    const res = await runUninstallCommand(parseCliOptions(["uninstall"]), {
      io,
      isInteractive: true,
      resolvePathOpts: { homedir: home },
    });

    expect(res.cancelled).toBe(false);
    expect(res.results[0]?.removed).toBe(true);
    const parsed = JSON.parse(await fs.readFile(cfgPath, "utf-8"));
    expect(parsed.mcpServers["mcp-agent-memory"]).toBeUndefined();
  });
});
