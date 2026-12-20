import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import * as yaml from "js-yaml";

export function splitFrontmatter(text: string): {
  frontmatterText: string | undefined;
  body: string;
} {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { frontmatterText: undefined, body: text };
  }

  const endIndex = normalized.indexOf("\n---\n", 4);
  if (endIndex === -1) {
    // Also accept a closing delimiter right at EOF (`\n---`).
    if (normalized.endsWith("\n---")) {
      const frontmatterText = normalized.slice(4, normalized.length - 4);
      return { frontmatterText, body: "" };
    }
    return { frontmatterText: undefined, body: text };
  }

  const frontmatterText = normalized.slice(4, endIndex);
  const body = normalized.slice(endIndex + "\n---\n".length);
  return { frontmatterText, body };
}

export function buildFrontmatterDocument(
  frontmatter: Record<string, unknown>,
  body: string,
): string {
  const frontmatterYaml = yaml.dump(frontmatter, {
    lineWidth: 120,
    noRefs: true,
    sortKeys: true,
  });

  return `---\n${frontmatterYaml}---\n${body.trim()}\n`;
}

const writeQueues = new Map<string, Promise<void>>();

export async function atomicWriteFile(
  filePath: string,
  content: string,
): Promise<void> {
  // Serialize in-process writes to the same path so Windows NTFS rename never
  // hits transient EPERM/EBUSY when two writers replace the target at once.
  const key = path.resolve(filePath);
  const previous = writeQueues.get(key) ?? Promise.resolve();

  const run = previous.catch(() => {}).then(async () => {
    // Per-write temp name prevents cross-process writers from colliding too.
    const tempPath = path.join(
      path.dirname(filePath),
      `.${path.basename(filePath)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
    );

    try {
      await fs.writeFile(tempPath, content, "utf-8");
      await fs.rename(tempPath, filePath);
    } catch (error) {
      await fs.rm(tempPath, { force: true }).catch(() => {});
      throw error;
    }
  });

  writeQueues.set(key, run);
  try {
    await run;
  } finally {
    if (writeQueues.get(key) === run) {
      writeQueues.delete(key);
    }
  }
}
