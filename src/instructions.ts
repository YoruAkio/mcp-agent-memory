export function buildMemoryGuide(
  disableGlobal = false,
  warnThreshold = 85,
): string {
  const scopeSection = disableGlobal
    ? "Only project scope is enabled. Save all durable notes in project blocks and pass projectDir (active workspace absolute path) when no default project directory is configured."
    : [
        "Memory blocks support two scopes:",
        "- global: Shared across all workspaces. Store user preferences, communication style, and assistant defaults here.",
        "- project: Tied to a workspace (<projectDir>/.agent-memory/memory/*.md). Store repository commands, architecture notes, conventions, and gotchas here. When running from a global MCP config without --project-dir or MCP roots, always pass projectDir as the active workspace's absolute path.",
      ].join("\n");

  return `<agent_memory_guide>
<overview>
This server stores persistent markdown memory blocks on local disk across conversations.
Because it operates as a standard MCP server without automatic context hooks, call memory_list / memory_get or read the memory://context resource at the start of a session or whenever you need up-to-date notes.
Each block has a label, a description explaining what belongs inside it, a soft character limit, and markdown body text.
</overview>

<tools>
- memory_list: Inspect available blocks, character usage, and budget status. Pass projectDir to include project blocks.
- memory_get: Read a block's fresh on-disk contents and modification timestamp.
- memory_set: Create or completely overwrite a block.
- memory_replace: Apply one or more exact string replacements atomically (prefer this for small edits).
- memory_oversized: List blocks near or over their character budget (metadata only).
</tools>

<budget_policy>
The chars_limit field is a soft budget so writes never fail mid-task.
When a block reaches ${warnThreshold}% of its limit (high budget) or exceeds it (over limit), compact it proactively with memory_replace by summarizing, deduplicating, and removing outdated entries, or raise its limit intentionally if all details remain necessary.
</budget_policy>

<scopes>
${scopeSection}
</scopes>
</agent_memory_guide>`;
}

export const DEFAULT_BLOCK_DESCRIPTIONS: Record<string, string> = {
  persona:
    "Assistant behavior block: style, tone, and working rules to keep consistent across sessions.",
  human:
    "User profile block: durable preferences, habits, environment details, and constraints.",
  project:
    "Project block: build commands, architecture notes, conventions, and known gotchas for this workspace.",
};

export function getDefaultBlockDescription(label: string): string {
  return (
    DEFAULT_BLOCK_DESCRIPTIONS[label] ??
    "Persistent memory block. Keep entries concise and up to date."
  );
}
