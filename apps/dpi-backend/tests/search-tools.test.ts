import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { SearchTools } from "../src/search-tools.js";

// A small project: two files, and a node_modules that find skips.
const dir = mkdtempSync(join(tmpdir(), "dpi-search-"));
mkdirSync(join(dir, "src"));
mkdirSync(join(dir, "node_modules", "x"), { recursive: true });
writeFileSync(join(dir, "README.md"), "hello world\n");
writeFileSync(join(dir, "src", "main.ts"), "export const answer = 42;\n// hello there\n");
writeFileSync(join(dir, "node_modules", "x", "index.ts"), "hello\n");

const env = new NodeExecutionEnv({ cwd: dir, shellEnv: { PATH: process.env.PATH ?? "" } });
const run = async (name: string, args: unknown) => {
  const tool = SearchTools.tools!.find((t) => t.name === name)!;
  const out = (await (tool.execute as Function)(args, { env }, {})) as { content: { text: string }[] };
  return out.content[0]!.text;
};

test("ls lists a folder, folders with a slash", async () => {
  assert.equal(await run("ls", {}), "node_modules/\nREADME.md\nsrc/");
});

test("find matches a glob by path or by name, and skips node_modules", async () => {
  assert.equal(await run("find", { pattern: "*.ts" }), "src/main.ts");
  assert.equal(await run("find", { pattern: "src/**/*.ts" }), "src/main.ts");
  assert.match(await run("find", { pattern: "*.py" }), /Nothing under .* matches/);
});

test("grep finds lines, says when nothing matches, and takes a pattern that looks like an option as a pattern", async () => {
  assert.match(await run("grep", { pattern: "answer", path: "src" }), /main\.ts:1:export const answer = 42;/);
  assert.match(await run("grep", { pattern: "HELLO", ignoreCase: true, glob: "*.md" }), /README\.md:1:hello world/);
  assert.match(await run("grep", { pattern: "nothing-here" }), /No match/);
  // Read as a pattern, never as ripgrep's --pre option (which would run a program).
  assert.match(await run("grep", { pattern: "--pre=touch" }), /No match/);
});
