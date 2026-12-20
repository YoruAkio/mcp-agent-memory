import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { atomicWriteFile, buildFrontmatterDocument, splitFrontmatter } from "./frontmatter";

let directory: string;
let file: string;

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-memory-frontmatter-"));
  file = path.join(directory, "block.md");
});

afterEach(async () => {
  await fs.rm(directory, { recursive: true, force: true });
});

describe("frontmatter", () => {
  test("round-trips a document", () => {
    const doc = buildFrontmatterDocument({ label: "notes", limit: 10 }, "body");
    const { frontmatterText, body } = splitFrontmatter(doc);

    expect(frontmatterText).toContain("label: notes");
    expect(body.trim()).toBe("body");
  });

  test("parses Windows CRLF frontmatter", () => {
    const doc = "---\r\nlabel: win-notes\r\nlimit: 42\r\n---\r\nline one\r\nline two\r\n";
    const { frontmatterText, body } = splitFrontmatter(doc);

    expect(frontmatterText).toBe("label: win-notes\nlimit: 42");
    expect(body.trim()).toBe("line one\nline two");
  });

  test("parses frontmatter when closing delimiter is at EOF", () => {
    const doc = "---\r\nlabel: empty\r\n---";
    const { frontmatterText, body } = splitFrontmatter(doc);

    expect(frontmatterText).toBe("label: empty");
    expect(body).toBe("");
  });

  test("treats text without frontmatter as the body", () => {
    const { frontmatterText, body } = splitFrontmatter("just text");

    expect(frontmatterText).toBeUndefined();
    expect(body).toBe("just text");
  });
});

describe("atomicWriteFile", () => {
  test("writes content that can be read back", async () => {
    await atomicWriteFile(file, "hello");
    expect(await fs.readFile(file, "utf-8")).toBe("hello");
  });

  test("leaves no temp files behind", async () => {
    await atomicWriteFile(file, "hello");
    expect(await fs.readdir(directory)).toEqual(["block.md"]);
  });

  test("concurrent writers to one path all resolve", async () => {
    const payloads = Array.from({ length: 8 }, (_, index) =>
      String.fromCharCode(65 + index).repeat(8192),
    );

    const results = await Promise.allSettled(
      payloads.map((payload) => atomicWriteFile(file, payload)),
    );

    const rejected = results.filter((result) => result.status === "rejected");
    expect(rejected.map((result) => String((result as PromiseRejectedResult).reason))).toEqual(
      [],
    );

    const written = await fs.readFile(file, "utf-8");
    expect(new Set(written).size).toBe(1);
    expect(payloads).toContain(written);
  });

  test("removes the temp file when the write fails", async () => {
    await fs.mkdir(file);
    await expect(atomicWriteFile(file, "hello")).rejects.toThrow();
    expect(await fs.readdir(directory)).toEqual(["block.md"]);
  });
});
