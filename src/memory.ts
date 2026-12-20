import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import * as yaml from "js-yaml";
import { z } from "zod";

import { atomicWriteFile, buildFrontmatterDocument, splitFrontmatter } from "./frontmatter";
import { getDefaultBlockDescription } from "./instructions";

export type MemoryScope = "global" | "project";

export type MemoryBlock = {
  scope: MemoryScope;
  label: string;
  description: string;
  limit: number;
  readOnly: boolean;
  value: string;
  filePath: string;
  lastModified: Date;
};

const FrontmatterSchema = z.looseObject({
  label: z.string().min(1).optional(),
  description: z.string().optional(),
  limit: z.number().int().positive().optional(),
  read_only: z.boolean().optional(),
});

type ParsedFrontmatter = z.infer<typeof FrontmatterSchema>;

function parseFrontmatter(frontmatterText: string | undefined): ParsedFrontmatter {
  if (!frontmatterText) {
    return {};
  }

  const loaded = yaml.load(frontmatterText);
  const parsed = FrontmatterSchema.safeParse(loaded);
  if (!parsed.success) {
    throw new Error(`Invalid frontmatter: ${parsed.error.message}`);
  }

  return parsed.data;
}

const DEFAULT_LIMIT = 5000;
export const DEFAULT_WARN_THRESHOLD = 85;

export type BlockBudgetStatus = "ok" | "high" | "over";

export type BlockBudgetInfo = {
  chars: number;
  limit: number;
  percent: number;
  free: number;
  overage: number;
  warnThreshold: number;
  status: BlockBudgetStatus;
  notice?: string;
};

export function evaluateBlockBudget(
  chars: number,
  limit: number,
  warnThreshold = DEFAULT_WARN_THRESHOLD,
): BlockBudgetInfo {
  const percent = limit > 0 ? (chars / limit) * 100 : 100;
  const free = Math.max(0, limit - chars);
  const overage = Math.max(0, chars - limit);

  if (overage > 0) {
    return {
      chars,
      limit,
      percent,
      free,
      overage,
      warnThreshold,
      status: "over",
      notice: `OVER BUDGET (${percent.toFixed(0)}%, over by ${overage} chars). Compact this block now with memory_replace (summarize, deduplicate, or prune stale details) or raise its limit intentionally.`,
    };
  }

  if (percent >= warnThreshold) {
    return {
      chars,
      limit,
      percent,
      free,
      overage,
      warnThreshold,
      status: "high",
      notice: `HIGH BUDGET (${percent.toFixed(0)}%, ${free} chars free). Compact this block soon with memory_replace to keep it concise and high-signal.`,
    };
  }

  return {
    chars,
    limit,
    percent,
    free,
    overage,
    warnThreshold,
    status: "ok",
  };
}

async function readBlockFile(
  scope: MemoryScope,
  filePath: string,
): Promise<MemoryBlock> {
  const [raw, stats] = await Promise.all([
    fs.readFile(filePath, "utf-8"),
    fs.stat(filePath),
  ]);
  const { frontmatterText, body } = splitFrontmatter(raw);
  const fm = parseFrontmatter(frontmatterText);

  const label = (fm.label ?? path.basename(filePath, path.extname(filePath))).trim();
  const description = (fm.description && fm.description.trim().length > 0
    ? fm.description
    : getDefaultBlockDescription(label)).trim();
  const limit = fm.limit ?? DEFAULT_LIMIT;
  const readOnly = (fm.read_only ?? false) === true;

  return {
    scope,
    label,
    description,
    limit,
    readOnly,
    value: body.trim(),
    filePath,
    lastModified: stats.mtime,
  };
}

async function writeBlockFile(
  filePath: string,
  block: Pick<MemoryBlock, "label" | "description" | "limit" | "readOnly" | "value">,
): Promise<void> {
  const content = buildFrontmatterDocument(
    {
      label: block.label,
      description: block.description,
      limit: block.limit,
      read_only: block.readOnly,
    },
    block.value,
  );

  await atomicWriteFile(filePath, content);
}

function validateLabel(label: string): string {
  const trimmed = label.trim();
  if (!/^[a-z0-9][a-z0-9-_]{1,60}$/i.test(trimmed)) {
    throw new Error(
      `Invalid label "${label}". Use letters/numbers/dash/underscore (2-61 chars).`,
    );
  }
  return trimmed;
}

function notFoundError(
  scope: MemoryScope,
  label: string,
  current: string,
  oldText: string,
  editIndex?: number,
): Error {
  const which = editIndex === undefined ? "" : ` (edit #${editIndex + 1})`;
  return new Error(
    `Old text not found in ${scope}:${label}${which}.\n` +
      `Searched for:\n${oldText}\n\n` +
      `Current value of ${scope}:${label} (chars=${current.length}):\n${current}`,
  );
}

export type MemoryWriteResult = {
  scope: MemoryScope;
  label: string;
  chars: number;
  limit: number;
  overage: number;
};

export type MemoryEdit = { oldText: string; newText: string };

export type MemoryStore = {
  ensureSeed(): Promise<void>;
  listBlocks(scope: MemoryScope | "all"): Promise<MemoryBlock[]>;
  getBlock(scope: MemoryScope, label: string): Promise<MemoryBlock>;
  setBlock(
    scope: MemoryScope,
    label: string,
    value: string,
    opts?: { description?: string; limit?: number },
  ): Promise<MemoryWriteResult>;
  replaceInBlock(
    scope: MemoryScope,
    label: string,
    oldText: string,
    newText: string,
    opts?: { limit?: number },
  ): Promise<MemoryWriteResult>;
  replaceManyInBlock(
    scope: MemoryScope,
    label: string,
    edits: MemoryEdit[],
    opts?: { limit?: number },
  ): Promise<MemoryWriteResult>;
};

const SEED_BLOCKS: Array<{ scope: MemoryScope; label: string }> = [
  { scope: "global", label: "persona" },
  { scope: "global", label: "human" },
  { scope: "project", label: "project" },
];

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function ensureGitignore(projectDirectory: string): Promise<void> {
  const memoryDir = path.join(projectDirectory, ".agent-memory", "memory");
  const gitignorePath = path.join(memoryDir, ".gitignore");

  await fs.mkdir(memoryDir, { recursive: true });

  if (await exists(gitignorePath)) {
    return;
  }

  await fs.writeFile(gitignorePath, "*\n", "utf-8");
}

function stableSortBlocks(blocks: MemoryBlock[]): MemoryBlock[] {
  const priority = (block: MemoryBlock): [number, string] => {
    if (block.scope === "global" && block.label === "persona") return [0, block.label];
    if (block.scope === "global" && block.label === "human") return [1, block.label];
    if (block.scope === "project" && block.label === "project") return [2, block.label];

    const scopeBase = block.scope === "global" ? 10 : 20;
    return [scopeBase, block.label];
  };

  blocks.sort((a, b) => {
    const [pa, la] = priority(a);
    const [pb, lb] = priority(b);
    if (pa !== pb) return pa - pb;
    return la.localeCompare(lb);
  });

  return blocks;
}

export type MemoryStoreOptions = {
  configDir?: string;
  disableGlobal?: boolean;
};

export function createMemoryStore(
  projectDirectory: string | (() => string),
  storeOpts?: MemoryStoreOptions,
): MemoryStore {
  const disableGlobal = storeOpts?.disableGlobal === true;
  const resolveProjectDir = () =>
    typeof projectDirectory === "function" ? projectDirectory() : projectDirectory;
  const resolveGlobalDir = () =>
    path.join(
      storeOpts?.configDir ?? path.join(os.homedir(), ".config", "mcp-agent-memory"),
      "memory",
    );

  function scopeDir(scope: MemoryScope): string {
    return scope === "global"
      ? resolveGlobalDir()
      : path.join(resolveProjectDir(), ".agent-memory", "memory");
  }

  function assertGlobalAllowed(scope: MemoryScope): void {
    if (disableGlobal && scope === "global") {
      throw new Error(
        "Global memory scope is disabled. Only project-scoped memory blocks are available.",
      );
    }
  }

  return {
    async ensureSeed() {
      await ensureGitignore(resolveProjectDir());

      for (const seed of SEED_BLOCKS) {
        if (disableGlobal && seed.scope === "global") {
          continue;
        }

        const dir = scopeDir(seed.scope);
        await fs.mkdir(dir, { recursive: true });

        const filePath = path.join(dir, `${seed.label}.md`);
        if (await exists(filePath)) {
          continue;
        }

        await writeBlockFile(filePath, {
          label: seed.label,
          description: "",
          limit: DEFAULT_LIMIT,
          readOnly: false,
          value: "",
        });
      }
    },

    async listBlocks(scope) {
      let scopes: MemoryScope[];
      if (scope === "all") {
        scopes = disableGlobal ? ["project"] : ["global", "project"];
      } else {
        if (disableGlobal && scope === "global") {
          return [];
        }
        scopes = [scope];
      }
      const blocks: MemoryBlock[] = [];

      for (const s of scopes) {
        const dir = scopeDir(s);
        if (!(await exists(dir))) {
          continue;
        }

        const entries = await fs.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isFile()) continue;
          if (!entry.name.endsWith(".md")) continue;

          const filePath = path.join(dir, entry.name);
          try {
            blocks.push(await readBlockFile(s, filePath));
          } catch {
            // Ignore invalid files silently and keep going.
          }
        }
      }

      return stableSortBlocks(blocks);
    },

    async getBlock(scope, label) {
      assertGlobalAllowed(scope);
      const safeLabel = validateLabel(label);
      const dir = scopeDir(scope);
      const filePath = path.join(dir, `${safeLabel}.md`);

      if (!(await exists(filePath))) {
        throw new Error(`Memory block not found: ${scope}:${safeLabel}`);
      }

      return readBlockFile(scope, filePath);
    },

    async setBlock(scope, label, value, opts) {
      assertGlobalAllowed(scope);
      const safeLabel = validateLabel(label);
      const dir = scopeDir(scope);
      await fs.mkdir(dir, { recursive: true });

      const filePath = path.join(dir, `${safeLabel}.md`);
      const existing = (await exists(filePath)) ? await readBlockFile(scope, filePath) : undefined;

      if (existing?.readOnly) {
        throw new Error(`Memory block is read-only: ${scope}:${safeLabel}`);
      }

      const description = (opts?.description ?? existing?.description ?? "").trim();
      const limit = opts?.limit ?? existing?.limit ?? DEFAULT_LIMIT;

      await writeBlockFile(filePath, {
        label: safeLabel,
        description,
        limit,
        readOnly: existing?.readOnly ?? false,
        value,
      });

      return {
        scope,
        label: safeLabel,
        chars: value.length,
        limit,
        overage: Math.max(0, value.length - limit),
      };
    },

    async replaceInBlock(scope, label, oldText, newText, opts) {
      return this.replaceManyInBlock(scope, label, [{ oldText, newText }], opts);
    },

    async replaceManyInBlock(scope, label, edits, opts) {
      assertGlobalAllowed(scope);
      const block = await this.getBlock(scope, label);
      if (block.readOnly) {
        throw new Error(`Memory block is read-only: ${scope}:${block.label}`);
      }

      if (edits.length === 0) {
        throw new Error(`No edits provided for ${scope}:${block.label}.`);
      }

      let next = block.value;
      for (const [index, edit] of edits.entries()) {
        if (edit.oldText.length === 0) {
          throw new Error(`Edit #${index + 1} has an empty oldText for ${scope}:${block.label}.`);
        }
        if (!next.includes(edit.oldText)) {
          throw notFoundError(scope, block.label, next, edit.oldText, index);
        }
        next = next.replace(edit.oldText, edit.newText);
      }

      const limit = opts?.limit ?? block.limit;

      await writeBlockFile(block.filePath, {
        label: block.label,
        description: block.description,
        limit,
        readOnly: block.readOnly,
        value: next,
      });

      return {
        scope,
        label: block.label,
        chars: next.length,
        limit,
        overage: Math.max(0, next.length - limit),
      };
    },
  };
}
