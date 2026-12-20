import { afterEach, describe, expect, mock, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { DEFAULT_WARN_THRESHOLD, formatHelpText, loadConfig, parseCliOptions } from "./config";

const dirs: string[] = [];

async function mkTmpDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-memory-config-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("loadConfig", () => {
  test("returns empty config when file does not exist", async () => {
    const dir = await mkTmpDir();
    const warn = mock(() => {});
    const config = await loadConfig(dir, warn);
    expect(config).toEqual({});
    expect(warn).not.toHaveBeenCalled();
  });

  test("returns parsed memory config including warn_threshold", async () => {
    const dir = await mkTmpDir();
    await fs.writeFile(
      path.join(dir, "agent-memory.json"),
      JSON.stringify({
        memory: { disable_global: true, warn_threshold: 75 },
      }),
    );
    const config = await loadConfig(dir);
    expect(config.memory?.disable_global).toBe(true);
    expect(config.memory?.warn_threshold).toBe(75);
  });

  test("ignores unknown top-level keys", async () => {
    const dir = await mkTmpDir();
    await fs.writeFile(
      path.join(dir, "agent-memory.json"),
      JSON.stringify({
        memory: { disable_global: true },
        custom_section: { enabled: true },
      }),
    );
    const config = await loadConfig(dir);
    expect(config.memory?.disable_global).toBe(true);
  });

  test.each([
    "not json{{{",
    '{"memory": {"disable_global": true}',
    "null",
    "[]",
    '"not an object"',
  ])("warns and uses defaults for malformed or non-object config: %s", async (raw) => {
    const dir = await mkTmpDir();
    await fs.writeFile(path.join(dir, "agent-memory.json"), raw);
    const warn = mock(() => {});
    expect(await loadConfig(dir, warn)).toEqual({});
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("global memory enabled"));
  });

  test.each([
    '{"memory": null}',
    '{"memory": {"disable_global": "true"}}',
    '{"memory": {"warn_threshold": 0}}',
    '{"memory": {"warn_threshold": 101}}',
    '{"memory": {"warn_threshold": "80"}}',
  ])("rejects invalid memory settings in a JSON object: %s", async (raw) => {
    const dir = await mkTmpDir();
    await fs.writeFile(path.join(dir, "agent-memory.json"), raw);
    await expect(loadConfig(dir)).rejects.toThrow("agent-memory.json");
  });
});

describe("parseCliOptions", () => {
  test("parses flags and env overrides", () => {
    const parsed = parseCliOptions(
      ["--disable-global", "--warn-threshold", "70", "--project-dir", "./proj"],
      { MCP_AGENT_MEMORY_CONFIG_DIR: "/custom/cfg" },
    );
    expect(parsed.configDir).toBe(path.resolve("/custom/cfg"));
    expect(parsed.projectDir).toBe(path.resolve("./proj"));
    expect(parsed.disableGlobal).toBe(true);
    expect(parsed.warnThreshold).toBe(70);
  });

  test("parses --warn-threshold=value and env var", () => {
    expect(parseCliOptions(["--warn-threshold=60"]).warnThreshold).toBe(60);
    expect(
      parseCliOptions([], { MCP_AGENT_MEMORY_WARN_THRESHOLD: "90" }).warnThreshold,
    ).toBe(90);
  });

  test("parses install and uninstall subcommands with options", () => {
    const install = parseCliOptions([
      "install",
      "antigravity",
      "--runner",
      "npx",
      "--dry-run",
      "-y",
      "--warn-threshold",
      "80",
    ]);
    expect(install.command).toBe("install");
    expect(install.targets).toEqual(["antigravity"]);
    expect(install.runner).toBe("npx");
    expect(install.dryRun).toBe(true);
    expect(install.yes).toBe(true);
    expect(install.warnThreshold).toBe(80);

    const multi = parseCliOptions(["install", "claude", "codex,opencode", "gemini"]);
    expect(multi.targets).toEqual(["claude-desktop", "codex", "opencode", "gemini-cli"]);

    const detected = parseCliOptions(["install", "detected"]);
    expect(detected.targets).toEqual(["detected"]);

    const local = parseCliOptions(["install", "--local", "--config-path", "./custom.toml"]);
    expect(local.command).toBe("install");
    expect(local.runner).toBe("local");
    expect(local.configPath).toBe(path.resolve("./custom.toml"));

    const uninstall = parseCliOptions(["uninstall", "all"]);
    expect(uninstall.command).toBe("uninstall");
    expect(uninstall.targets).toEqual(["all"]);
  });

  test.each([
    [["--warn-threshold", "0"]],
    [["--warn-threshold", "105"]],
    [["--warn-threshold", "abc"]],
    [["--warn-threshold=NaN"]],
    [["--runner", "pip"]],
    [["install", "unknown-editor"]],
    [["--unknown-flag"]],
  ])("rejects invalid flag or value: %j", (args) => {
    expect(() => parseCliOptions(args)).toThrow();
  });

  test("formatHelpText documents install/uninstall and all supported clients", () => {
    const help = formatHelpText();
    expect(help).toContain("bunx @yoruakio/mcp-agent-memory install");
    expect(help).toContain("claude-code");
    expect(help).toContain("codex");
    expect(help).toContain("opencode");
    expect(help).toContain("windsurf");
    expect(help).toContain("gemini-cli");
    expect(help).toContain("vscode");
    expect(help).toContain("detected");
    expect(help).toContain("--warn-threshold");
    expect(help).toContain(String(DEFAULT_WARN_THRESHOLD));
    expect(help).toContain("--disable-global");
  });
});
