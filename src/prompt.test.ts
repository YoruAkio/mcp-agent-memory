import { describe, expect, test } from "bun:test";

import type { MemoryBlock } from "./memory";
import { renderMemoryBlocks } from "./prompt";

describe("renderMemoryBlocks", () => {
  test("renders stable xml with line numbers and over-budget notice", () => {
    const xml = renderMemoryBlocks([
      {
        scope: "global",
        label: "human",
        description: "User prefs <xml> & stuff",
        limit: 10,
        readOnly: false,
        value: "line one\nline two",
        filePath: "/tmp/human.md",
        lastModified: new Date("2025-01-15T10:30:00Z"),
      },
    ]);

    expect(xml).toContain("<agent_memory_guide>");
    expect(xml).toContain("<budget_policy>");
    expect(xml).toContain("Active local memory blocks:");
    expect(xml).toContain("<memory_actions>");
    expect(xml).toContain("<memory_blocks>");
    expect(xml).toContain("User prefs &lt;xml&gt; &amp; stuff");
    expect(xml).toContain("Do NOT include line number prefixes");
    expect(xml).toContain("1→ line one");
    expect(xml).toContain("2→ line two");
    expect(xml).toContain("over_limit=true (over=7 chars)");
    expect(xml).toContain("budget_status=over (170%)");
    expect(xml).toContain("OVER BUDGET");
  });

  test("renders high-budget compaction notice before limit is exceeded", () => {
    const xml = renderMemoryBlocks(
      [
        {
          scope: "project",
          label: "project",
          description: "Project info",
          limit: 100,
          readOnly: false,
          value: "x".repeat(86),
          filePath: "/tmp/project.md",
          lastModified: new Date("2025-01-15T10:30:00Z"),
        },
      ],
      { warnThreshold: 85 },
    );

    expect(xml).toContain("over_limit=false");
    expect(xml).toContain("budget_status=high (86%)");
    expect(xml).toContain("HIGH BUDGET");
    expect(xml).toContain("Compact this block soon with memory_replace");
  });

  test("renders cache-stable output without timestamps", () => {
    const blocks: MemoryBlock[] = [
      {
        scope: "global",
        label: "human",
        description: "User prefs",
        limit: 10,
        readOnly: false,
        value: "hi",
        filePath: "/tmp/human.md",
        lastModified: new Date("2025-01-15T10:30:00Z"),
      },
    ];
    expect(renderMemoryBlocks(blocks)).toBe(renderMemoryBlocks(blocks));
  });

  test("returns empty string when no blocks exist", () => {
    expect(renderMemoryBlocks([])).toBe("");
  });

  test("respects disableGlobal and warnThreshold in memory instructions", () => {
    const xml = renderMemoryBlocks(
      [
        {
          scope: "project",
          label: "project",
          description: "Project info",
          limit: 5000,
          readOnly: false,
          value: "hi",
          filePath: "/tmp/project.md",
          lastModified: new Date("2025-01-15T10:30:00Z"),
        },
      ],
      { disableGlobal: true, warnThreshold: 70 },
    );

    expect(xml).toContain("Only project scope is enabled");
    expect(xml).not.toContain("- global:");
    expect(xml).toContain("70%");
    expect(xml).toContain("budget_status=ok");
  });
});
