#!/usr/bin/env node
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { formatHelpText, parseCliOptions } from "./src/config";
import { runInstallCommand, runUninstallCommand } from "./src/installer";
import { createAgentMemoryServer, SERVER_NAME, SERVER_VERSION } from "./src/server";

export { createAgentMemoryServer, SERVER_NAME, SERVER_VERSION } from "./src/server";
export type { AgentMemoryServerHandle, AgentMemoryServerOptions } from "./src/server";

async function main(): Promise<void> {
  const options = parseCliOptions(process.argv.slice(2));

  if (options.help) {
    console.log(formatHelpText());
    return;
  }
  if (options.version) {
    console.log(`${SERVER_NAME} ${SERVER_VERSION}`);
    return;
  }

  if (options.command === "install") {
    await runInstallCommand(options, {
      localEntryPath: fileURLToPath(import.meta.url),
    });
    return;
  }

  if (options.command === "uninstall") {
    await runUninstallCommand(options);
    return;
  }

  const handle = await createAgentMemoryServer({
    configDir: options.configDir,
    projectDir: options.projectDir,
    disableGlobal: options.disableGlobal,
    warnThreshold: options.warnThreshold,
  });

  const transport = new StdioServerTransport();
  await handle.server.connect(transport);

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    try {
      await handle.close();
    } finally {
      process.exit(0);
    }
  };

  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]!) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  main().catch((error) => {
    console.error(`[${SERVER_NAME}] Fatal error:`, error);
    process.exit(1);
  });
}
