import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import {
  DEFAULT_WARN_THRESHOLD,
  MISSING_PROJECT_DIR_ERROR,
  evaluateBlockBudget,
} from "./memory";
import type {
  MemoryBlock,
  MemoryEdit,
  MemoryScope,
  MemoryStore,
  MemoryWriteResult,
} from "./memory";

export type MemoryToolOptions = {
  disableGlobal?: boolean;
  warnThreshold?: number;
  hasDefaultProjectDir?: () => boolean;
};

const LABEL_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9-_]{1,60}$/;

const labelSchema = z
  .string()
  .min(2)
  .max(61)
  .regex(LABEL_PATTERN, "Use letters/numbers/dash/underscore (2-61 chars).");

const projectDirSchema = z
  .string()
  .min(1)
  .optional()
  .describe("Absolute path to the active workspace directory for project-scoped blocks.");

function textResult(text: string): CallToolResult {
  return {
    content: [{ type: "text", text }],
  };
}

function errorResult(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return {
    content: [{ type: "text", text: message }],
    isError: true,
  };
}

async function runTool(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    return errorResult(error);
  }
}

function formatWriteResult(
  verb: string,
  result: MemoryWriteResult,
  warnThreshold: number,
): CallToolResult {
  const budget = evaluateBlockBudget(result.chars, result.limit, warnThreshold);
  const base = `${verb} memory block ${result.scope}:${result.label} (chars=${result.chars}/${result.limit}).`;
  const warning = budget.notice ? ` ${budget.notice}` : "";
  return textResult(base + warning);
}

export function registerMemoryTools(
  server: McpServer,
  store: MemoryStore,
  opts?: MemoryToolOptions,
): void {
  const disableGlobal = opts?.disableGlobal === true;
  const warnThreshold = opts?.warnThreshold ?? DEFAULT_WARN_THRESHOLD;
  const hasProjectDir = (override?: string) =>
    Boolean(override?.trim()) || (opts?.hasDefaultProjectDir?.() ?? false);

  const listScopeSchema = disableGlobal
    ? z.enum(["all", "project"])
    : z.enum(["all", "global", "project"]);

  const blockScopeSchema = disableGlobal
    ? z.enum(["project"])
    : z.enum(["global", "project"]);

  server.registerTool(
    "memory_list",
    {
      description:
        "List available memory blocks (labels, descriptions, sizes, and budget status). " +
        "Pass projectDir (active workspace absolute path) to include project-scoped blocks when no default project directory is configured.",
      inputSchema: z.strictObject({
        scope: listScopeSchema.optional(),
        projectDir: projectDirSchema,
      }),
    },
    async (args) =>
      runTool(async () => {
        const scope = (args.scope ?? "all") as MemoryScope | "all";
        const blocks = await store.listBlocks(scope, args.projectDir);
        if (blocks.length === 0) {
          if (disableGlobal && !hasProjectDir(args.projectDir)) {
            return textResult(MISSING_PROJECT_DIR_ERROR);
          }
          return textResult("No memory blocks found.");
        }

        let hasBudgetWarning = false;
        const formatted = blocks.map((b) => {
          const budget = evaluateBlockBudget(b.value.length, b.limit, warnThreshold);
          let badge = "";
          if (budget.status === "over") {
            hasBudgetWarning = true;
            badge = ` [OVER BUDGET +${budget.overage} chars]`;
          } else if (budget.status === "high") {
            hasBudgetWarning = true;
            badge = ` [HIGH BUDGET ${budget.percent.toFixed(0)}%]`;
          }

          return `${b.scope}:${b.label}\n  read_only=${b.readOnly} chars=${b.value.length}/${b.limit}${badge}\n  ${b.description}`;
        });

        if (hasBudgetWarning) {
          formatted.push(
            `Note: One or more memory blocks are at high or over budget (>= ${warnThreshold}%). Compact them with memory_get + memory_replace or run memory_oversized.`,
          );
        }

        return textResult(formatted.join("\n\n"));
      }),
  );

  server.registerTool(
    "memory_get",
    {
      description:
        "Read a memory block's current on-disk value, modification time, and budget warnings. " +
        "Use it before memory_replace when exact oldText is uncertain. " +
        "Pass projectDir for project-scoped blocks when no default project directory is configured. " +
        "Without scope, project is tried before global when a project directory is available.",
      inputSchema: z.strictObject({
        label: labelSchema,
        scope: blockScopeSchema.optional(),
        projectDir: projectDirSchema,
      }),
    },
    async (args) =>
      runTool(async () => {
        const requestedScope = args.scope as MemoryScope | undefined;
        let scopes: MemoryScope[];
        if (requestedScope) {
          scopes = [requestedScope];
        } else if (hasProjectDir(args.projectDir)) {
          scopes = disableGlobal ? ["project"] : ["project", "global"];
        } else if (!disableGlobal) {
          scopes = ["global"];
        } else {
          throw new Error(MISSING_PROJECT_DIR_ERROR);
        }

        let block: MemoryBlock | undefined;
        for (const scope of scopes) {
          try {
            block = await store.getBlock(scope, args.label, args.projectDir);
            break;
          } catch (error) {
            if (requestedScope) throw error;
          }
        }

        if (!block) {
          throw new Error(
            `Memory block not found: ${args.label} (scopes tried: ${scopes.join(", ")}).`,
          );
        }

        const budget = evaluateBlockBudget(block.value.length, block.limit, warnThreshold);
        const lines = [
          `${block.scope}:${block.label}`,
          `chars=${block.value.length}/${block.limit} read_only=${block.readOnly}`,
          `last_modified=${block.lastModified.toISOString()}`,
        ];
        if (budget.notice) {
          lines.push(`budget_warning=${budget.notice}`);
        }
        lines.push(block.description, "", block.value);

        return textResult(lines.join("\n"));
      }),
  );

  server.registerTool(
    "memory_set",
    {
      description:
        "Create or update a memory block (full overwrite). The optional limit is a soft " +
        "in-context budget: blocks at or above the warning threshold or over limit emit " +
        "compaction warnings. Pass projectDir for project-scoped blocks when no default " +
        "project directory is configured. Prefer memory_replace for small edits because " +
        "rewriting a block costs more output tokens.",
      inputSchema: z.strictObject({
        label: labelSchema,
        scope: blockScopeSchema.optional(),
        value: z.string(),
        description: z.string().optional(),
        limit: z.number().int().min(1).optional(),
        projectDir: projectDirSchema,
      }),
    },
    async (args) =>
      runTool(async () => {
        const scope = (args.scope ?? "project") as MemoryScope;
        const result = await store.setBlock(scope, args.label, args.value, {
          description: args.description,
          limit: args.limit,
          projectDir: args.projectDir,
        });
        return formatWriteResult("Updated", result, warnThreshold);
      }),
  );

  server.registerTool(
    "memory_replace",
    {
      description:
        "Replace text within a memory block. Pass oldText/newText for one edit or edits " +
        "for several replacements applied atomically in order. Use memory_get first when " +
        "exact text is uncertain. Pass projectDir for project-scoped blocks when no default " +
        "project directory is configured. The optional limit updates the block's soft budget.",
      inputSchema: z.strictObject({
        label: labelSchema,
        scope: blockScopeSchema.optional(),
        oldText: z.string().optional(),
        newText: z.string().optional(),
        edits: z
          .array(
            z.strictObject({
              oldText: z.string().min(1),
              newText: z.string(),
            }),
          )
          .min(1)
          .optional(),
        limit: z.number().int().min(1).optional(),
        projectDir: projectDirSchema,
      }),
    },
    async (args) =>
      runTool(async () => {
        const scope = (args.scope ?? "project") as MemoryScope;
        const edits: MemoryEdit[] | undefined = args.edits?.length
          ? args.edits
          : args.oldText !== undefined && args.newText !== undefined
            ? [{ oldText: args.oldText, newText: args.newText }]
            : undefined;
        if (!edits) {
          throw new Error("memory_replace requires oldText/newText or a non-empty edits array.");
        }
        const result = await store.replaceManyInBlock(scope, args.label, edits, {
          limit: args.limit,
          projectDir: args.projectDir,
        });
        return formatWriteResult("Updated", result, warnThreshold);
      }),
  );

  server.registerTool(
    "memory_oversized",
    {
      description:
        "List memory blocks close to or over their soft character limit, worst first. " +
        "Returns metadata only, never block contents. Defaults to the configured warning " +
        `threshold (${warnThreshold}%). Pass projectDir to inspect project-scoped blocks ` +
        "when no default project directory is configured. Use memory_get and batch " +
        "memory_replace to compact matching blocks.",
      inputSchema: z.strictObject({
        threshold: z.number().min(0).max(100).optional(),
        scope: listScopeSchema.optional(),
        name: z.string().optional(),
        projectDir: projectDirSchema,
      }),
    },
    async (args) =>
      runTool(async () => {
        const threshold = args.threshold ?? warnThreshold;
        const scope = (args.scope ?? "all") as MemoryScope | "all";
        const needle = args.name?.trim().toLowerCase();
        let blocks = await store.listBlocks(scope, args.projectDir);
        if (needle) {
          blocks = blocks.filter((block) => block.label.toLowerCase().includes(needle));
        }

        const rows = blocks
          .map((block) => ({
            block,
            percent: block.limit > 0 ? (block.value.length / block.limit) * 100 : 100,
            free: Math.max(0, block.limit - block.value.length),
            over: Math.max(0, block.value.length - block.limit),
          }))
          .filter((row) => row.percent >= threshold)
          .sort((a, b) => b.percent - a.percent);

        if (rows.length === 0) {
          return textResult(
            `No memory blocks at or above ${threshold}% of their limit (checked ${blocks.length}, scope=${scope}).`,
          );
        }

        const lines = rows.map((row, index) => {
          const block = row.block;
          return [
            `${index + 1}. ${block.scope}:${block.label} — ${row.percent.toFixed(1)}% ` +
              `(chars=${block.value.length}/${block.limit}, free=${row.free}, over=${row.over}) ` +
              `read_only=${block.readOnly}`,
            block.description ? `   ${block.description}` : "",
          ]
            .filter(Boolean)
            .join("\n");
        });
        const overCount = rows.filter((row) => row.over > 0).length;

        return textResult(
          [
            `Oversized memory blocks (>= ${threshold}%): ${rows.length} of ${blocks.length}, worst first.`,
            "",
            lines.join("\n"),
            "",
            `Summary: ${overCount} over limit, ${rows.length} at/above threshold. Action: compact matching blocks with memory_get + memory_replace (summarize, deduplicate, prune stale entries) or raise their limit intentionally.`,
          ].join("\n"),
        );
      }),
  );
}
