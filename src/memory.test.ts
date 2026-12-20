import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { createMemoryStore, evaluateBlockBudget } from "./memory";

describe("memory store", () => {
  let root: string;
  let configDir: string;
  let projectDir: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-memory-store-"));
    configDir = path.join(root, "config");
    projectDir = path.join(root, "project");
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  test("seeds and writes blocks with stable sort order", async () => {
    const store = createMemoryStore(projectDir, { configDir });
    await store.ensureSeed();

    const blocks = await store.listBlocks("all");
    const labels = blocks.map((b) => `${b.scope}:${b.label}`);

    expect(labels).toEqual(["global:persona", "global:human", "project:project"]);
    expect(
      await fs.readFile(path.join(projectDir, ".agent-memory", "memory", ".gitignore"), "utf-8"),
    ).toBe("*\n");

    await store.setBlock("project", "project", "hello");
    const b = await store.getBlock("project", "project");
    expect(b.value).toBe("hello");
  });

  test("project-only seeding never creates global memory", async () => {
    const store = createMemoryStore(projectDir, { configDir, disableGlobal: true });
    await store.ensureSeed();

    expect((await store.listBlocks("all")).map((b) => `${b.scope}:${b.label}`)).toEqual([
      "project:project",
    ]);
    await expect(fs.access(path.join(configDir, "memory"))).rejects.toThrow();
    expect(
      await fs.readFile(path.join(projectDir, ".agent-memory", "memory", ".gitignore"), "utf-8"),
    ).toBe("*\n");
  });

  test("disabled global access preserves files for re-enabling", async () => {
    const enabled = createMemoryStore(projectDir, { configDir });
    await enabled.ensureSeed();
    await enabled.setBlock("global", "human", "Shared preferences");
    await enabled.setBlock("project", "human", "Project preferences");
    const globalBlocks = await enabled.listBlocks("global");
    const originals = await Promise.all(globalBlocks.map((b) => fs.readFile(b.filePath, "utf-8")));

    const disabled = createMemoryStore(projectDir, { configDir, disableGlobal: true });
    await disabled.ensureSeed();
    expect(await disabled.listBlocks("global")).toEqual([]);
    expect((await disabled.listBlocks("all")).map((b) => `${b.scope}:${b.label}`)).toEqual([
      "project:project",
      "project:human",
    ]);
    await expect(disabled.getBlock("global", "human")).rejects.toThrow(
      "Global memory scope is disabled",
    );
    await expect(disabled.setBlock("global", "human", "wrong")).rejects.toThrow(
      "Global memory scope is disabled",
    );
    await expect(disabled.replaceInBlock("global", "human", "Shared", "wrong")).rejects.toThrow(
      "Global memory scope is disabled",
    );
    await disabled.replaceInBlock("project", "human", "Project", "Updated");
    expect((await disabled.getBlock("project", "human")).value).toBe("Updated preferences");

    const restored = createMemoryStore(projectDir, { configDir, disableGlobal: false });
    await restored.ensureSeed();
    expect((await restored.listBlocks("global")).map((b) => b.label)).toEqual([
      "persona",
      "human",
    ]);
    expect((await restored.getBlock("global", "human")).value).toBe("Shared preferences");
    expect(await Promise.all(globalBlocks.map((b) => fs.readFile(b.filePath, "utf-8")))).toEqual(
      originals,
    );
  });

  test("enforces read_only blocks on set and replace", async () => {
    const store = createMemoryStore(projectDir, { configDir, disableGlobal: true });
    await store.ensureSeed();
    const filePath = path.join(projectDir, ".agent-memory", "memory", "locked.md");
    await fs.writeFile(
      filePath,
      "---\nlabel: locked\ndescription: Read only\nlimit: 100\nread_only: true\n---\nfixed\n",
      "utf-8",
    );

    await expect(store.setBlock("project", "locked", "new")).rejects.toThrow("read-only");
    await expect(store.replaceInBlock("project", "locked", "fixed", "new")).rejects.toThrow(
      "read-only",
    );
  });

  test("soft limits report overage without rejecting writes", async () => {
    const store = createMemoryStore(projectDir, { configDir, disableGlobal: true });
    await store.ensureSeed();

    const set = await store.setBlock("project", "project", "abcdef", { limit: 3 });
    expect(set).toMatchObject({ chars: 6, limit: 3, overage: 3 });
    const replace = await store.replaceInBlock("project", "project", "f", "fghi");
    expect(replace).toMatchObject({ chars: 9, limit: 3, overage: 6 });
    expect((await store.getBlock("project", "project")).value).toBe("abcdefghi");
  });

  test("batch replace is atomic and reports the current value on mismatch", async () => {
    const store = createMemoryStore(projectDir, { configDir, disableGlobal: true });
    await store.ensureSeed();
    await store.setBlock("project", "project", "alpha\nbeta\ngamma");

    await store.replaceManyInBlock("project", "project", [
      { oldText: "beta", newText: "BETA" },
      { oldText: "gamma", newText: "GAMMA" },
    ]);
    expect((await store.getBlock("project", "project")).value).toBe("alpha\nBETA\nGAMMA");

    await expect(
      store.replaceManyInBlock("project", "project", [
        { oldText: "alpha", newText: "ALPHA" },
        { oldText: "missing", newText: "value" },
      ]),
    ).rejects.toThrow(/Current value of project:project[\s\S]*ALPHA/);
    expect((await store.getBlock("project", "project")).value).toBe("alpha\nBETA\nGAMMA");
  });

  test("supports dynamic project directory resolver", async () => {
    const projectA = path.join(root, "proj-a");
    const projectB = path.join(root, "proj-b");
    let current = projectA;
    const store = createMemoryStore(() => current, { configDir, disableGlobal: true });
    await store.ensureSeed();
    await store.setBlock("project", "project", "in A");

    current = projectB;
    await store.ensureSeed();
    await store.setBlock("project", "project", "in B");

    current = projectA;
    expect((await store.getBlock("project", "project")).value).toBe("in A");
    current = projectB;
    expect((await store.getBlock("project", "project")).value).toBe("in B");
  });

  test("seeds global only and isolates per-call projectDir without cwd fallback", async () => {
    const repoA = path.join(root, "repo-a");
    const repoB = path.join(root, "repo-b");
    const store = createMemoryStore(undefined, { configDir });
    await store.ensureSeed();

    expect((await store.listBlocks("all")).map((b) => `${b.scope}:${b.label}`)).toEqual([
      "global:persona",
      "global:human",
    ]);
    await expect(store.setBlock("project", "project", "x")).rejects.toThrow(
      "No project directory configured",
    );

    await store.setBlock("project", "project", "notes A", { projectDir: repoA });
    await store.setBlock("project", "project", "notes B", { projectDir: repoB });

    expect((await store.getBlock("project", "project", repoA)).value).toBe("notes A");
    expect((await store.getBlock("project", "project", repoB)).value).toBe("notes B");
    expect(
      await fs.readFile(path.join(repoA, ".agent-memory", "memory", ".gitignore"), "utf-8"),
    ).toBe("*\n");
    expect(
      await fs.readFile(path.join(repoB, ".agent-memory", "memory", ".gitignore"), "utf-8"),
    ).toBe("*\n");
  });
});

describe("evaluateBlockBudget", () => {
  test("returns ok when below warnThreshold", () => {
    const budget = evaluateBlockBudget(50, 100, 85);
    expect(budget.status).toBe("ok");
    expect(budget.percent).toBe(50);
    expect(budget.free).toBe(50);
    expect(budget.overage).toBe(0);
    expect(budget.notice).toBeUndefined();
  });

  test("returns high when at or above warnThreshold and within limit", () => {
    const budget = evaluateBlockBudget(85, 100, 85);
    expect(budget.status).toBe("high");
    expect(budget.percent).toBe(85);
    expect(budget.free).toBe(15);
    expect(budget.overage).toBe(0);
    expect(budget.notice).toContain("HIGH BUDGET");
    expect(budget.notice).toContain("memory_replace");
  });

  test("returns over when above limit", () => {
    const budget = evaluateBlockBudget(110, 100, 85);
    expect(budget.status).toBe("over");
    expect(budget.percent).toBeCloseTo(110, 5);
    expect(budget.free).toBe(0);
    expect(budget.overage).toBe(10);
    expect(budget.notice).toContain("OVER BUDGET");
    expect(budget.notice).toContain("memory_replace");
  });
});
