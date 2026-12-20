import { buildMemoryGuide } from "./instructions";
import { DEFAULT_WARN_THRESHOLD, evaluateBlockBudget } from "./memory";
import type { MemoryBlock } from "./memory";

const LINE_NUMBER_WARNING =
  "# NOTE: Line numbers shown below (with arrows like '1→') are for display only. Do NOT include line number prefixes in memory edit calls.";

function renderMemoryActions(): string {
  return `<memory_actions>
- Use memory_set or memory_replace to update blocks.
- Use memory_get to inspect the current on-disk value and modification time.
- Use memory_oversized to audit high or over-budget blocks before compacting with memory_replace.
</memory_actions>`;
}

export function renderMemoryBlocks(
  blocks: MemoryBlock[],
  opts?: { disableGlobal?: boolean; warnThreshold?: number },
): string {
  if (blocks.length === 0) {
    return "";
  }

  const warnThreshold = opts?.warnThreshold ?? DEFAULT_WARN_THRESHOLD;

  const parts: string[] = [
    buildMemoryGuide(opts?.disableGlobal, warnThreshold),
    "",
    "<memory_blocks>",
    "Active local memory blocks:",
    "",
  ];

  for (const block of blocks) {
    const desc = block.description
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");

    const numberedValue = block.value
      ? block.value.split("\n").map((line, i) => `${i + 1}→ ${line}`).join("\n")
      : "";

    const budget = evaluateBlockBudget(block.value.length, block.limit, warnThreshold);
    const overLimitLine = budget.overage > 0
      ? `\n- over_limit=true (over=${budget.overage} chars)`
      : "\n- over_limit=false";
    const budgetStatusLine = `\n- budget_status=${budget.status} (${budget.percent.toFixed(0)}%)`;
    const budgetNoticeLine = budget.notice ? `\n${budget.notice}` : "";

    const memoryBlock = `<${block.label}>
<description>
${desc}
</description>
<metadata>
- chars_current=${block.value.length}
- chars_limit=${block.limit}${overLimitLine}${budgetStatusLine}
- read_only=${block.readOnly}
- scope=${block.scope}
</metadata>
<warning>
${LINE_NUMBER_WARNING}${budgetNoticeLine}
</warning>
<value>
${numberedValue}
</value>
</${block.label}>`;

    parts.push(memoryBlock);
  }

  parts.push("</memory_blocks>");
  parts.push("");
  parts.push(renderMemoryActions());

  return parts.join("\n");
}
