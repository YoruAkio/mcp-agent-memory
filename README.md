<div align="center">

<h1>mcp-agent-memory</h1>

<p>Local stdio MCP server for persistent, editable markdown memory blocks with soft size budgets and compaction warnings.</p>

</div>

Runs locally with no cloud service, no API keys, and no auto-load hooks.

## Quick start

Run the interactive multi-select installer with `bunx` (recommended):

```bash
bunx @yoruakio/mcp-agent-memory install
```

Or pass one or more clients directly (or `detected` / `all`):

```bash
bunx @yoruakio/mcp-agent-memory install detected
bunx @yoruakio/mcp-agent-memory install claude-code codex opencode
```

Supported clients: `antigravity`, `claude-desktop` (`claude`), `claude-code`, `codex`, `opencode`, `cursor`, `windsurf`, `gemini-cli` (`gemini`), `vscode`.

Using Node.js instead of Bun? Use `npx`:

```bash
npx -y @yoruakio/mcp-agent-memory install --runner npx
```

To remove the entry later:

```bash
bunx @yoruakio/mcp-agent-memory uninstall
```

### Manual config

```json
{
  "mcpServers": {
    "mcp-agent-memory": {
      "command": "bunx",
      "args": ["@yoruakio/mcp-agent-memory"]
    }
  }
}
```

Node.js fallback with `npx`:

```json
{
  "mcpServers": {
    "mcp-agent-memory": {
      "command": "npx",
      "args": ["-y", "@yoruakio/mcp-agent-memory"]
    }
  }
}
```

Add `--project-dir <path>` to `args` to pin a default workspace, or omit it to follow MCP `roots` and let the agent pass `projectDir` per tool call.

## Tools and resources

| Tool | Purpose |
|------|---------|
| `memory_list` | List memory blocks with sizes and budget flags |
| `memory_get` | Read a block's fresh on-disk value, timestamp, and budget warning |
| `memory_set` | Create or overwrite a block |
| `memory_replace` | Apply one or more exact replacements atomically |
| `memory_oversized` | List blocks at or above the warning threshold (metadata only) |

All five tools accept an optional `projectDir` (absolute workspace path) so one global server can manage separate project memory folders across repos.

- **Resources:** `memory://context` renders all active blocks as structured XML with line numbers; `memory://{scope}/{label}` reads one block.
- **Prompt:** `memory_context` loads the rendered blocks on demand.

## Storage and budgets

Blocks are plain markdown files with YAML frontmatter (`label`, `description`, `limit`, `read_only`). Global blocks (`persona`, `human`) seed on startup; project blocks (`project`) are only created when `projectDir`, `--project-dir`, or MCP `roots` is provided.

- **Global:** `~/.config/mcp-agent-memory/memory/*.md`
- **Project:** `<project>/.agent-memory/memory/*.md` (auto-gitignored)

Each block defaults to a soft `limit` of `5000` characters and a warning threshold of `85%`. Writes never fail for size. Once a block hits the threshold or goes over limit, tool responses, `memory://context`, and server instructions tell the agent to compact it with `memory_replace` or raise `limit` intentionally.

## Configuration

Optional config at `~/.config/mcp-agent-memory/agent-memory.json`:

```json
{
  "memory": {
    "disable_global": false,
    "warn_threshold": 85
  }
}
```

| Flag | Env var | Description |
|------|---------|-------------|
| `--config-dir <path>` | `MCP_AGENT_MEMORY_CONFIG_DIR` | Override global config and memory directory |
| `--project-dir <path>` | `MCP_AGENT_MEMORY_PROJECT_DIR` | Pin default project directory |
| `--disable-global` | `MCP_AGENT_MEMORY_DISABLE_GLOBAL=true` | Use project scope only |
| `--warn-threshold <1-100>` | `MCP_AGENT_MEMORY_WARN_THRESHOLD` | Compaction warning threshold % (default `85`) |

Installer flags: `--runner <bunx|npx|local>`, `--local`, `--config-path <path>`, `--dry-run`, `-y`/`--yes`.

## Development

```bash
bun install
bun run typecheck
bun run build
bun run test
```

Wire a local checkout directly into your MCP client:

```bash
bun run ./index.ts install antigravity --local
```

## License

[MIT](LICENSE) © Yoru Akio
