/**
 * Read-only search tools, after Pi's own read-only set (`read`, `grep`, `find`, `ls`): they list and search files and
 * change nothing, so a read-only agent keeps them (they are not in WRITE_TOOLS). They work through the call's
 * execution environment, as `read` does. `grep` runs ripgrep (or grep) with an argument list, never through a shell.
 */
import { matchesGlob, posix } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import { defineExtension, defineTool, type ToolExecutionApi } from "@earendil-works/pi-durable";
import { getOrThrow, type ExecutionEnv } from "@earendil-works/pi-durable/env";

const MAX_LS = 500;
const MAX_FIND = 1000;
/** Entries `find` looks at, at most: a whole home folder would take too long. */
const MAX_VISITED = 50_000;
const MAX_GREP_BYTES = 50 * 1024;
/** Folders `find` does not go into: they are big, and rarely what an agent looks for. */
const SKIPPED = new Set([".git", "node_modules"]);

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });

function envOf(api: ToolExecutionApi): ExecutionEnv {
  if (api.env === undefined) throw new Error("No execution environment is configured");
  return api.env as ExecutionEnv;
}

const ls = defineTool({
  name: "ls",
  description: `List a folder: its files, and its folders with a trailing /. Up to ${MAX_LS} entries, sorted.`,
  parameters: Type.Object({
    path: Type.Optional(Type.String({ description: "The folder (relative or absolute); default the working folder" })),
  }),
  async execute(args, api, context) {
    const env = envOf(api);
    const folder = getOrThrow(await env.absolutePath(args.path ?? ".", context));
    const entries = getOrThrow(await env.listDir(folder, context))
      .map((e) => (e.kind === "directory" ? `${e.name}/` : e.name))
      .sort((a, b) => a.localeCompare(b));
    if (entries.length === 0) return text(`${folder} is empty.`);
    const shown = entries.slice(0, MAX_LS).join("\n");
    return text(entries.length > MAX_LS ? `${shown}\n[… ${entries.length - MAX_LS} more]` : shown);
  },
});

const find = defineTool({
  name: "find",
  description: `Find files by a glob pattern, such as "*.ts" or "src/**/*.test.ts", under a folder. Skips .git and node_modules. Up to ${MAX_FIND} paths.`,
  parameters: Type.Object({
    pattern: Type.String({ description: "A glob: matched against the path under the folder, and against the name alone" }),
    path: Type.Optional(Type.String({ description: "The folder to search (relative or absolute); default the working folder" })),
  }),
  async execute(args, api, context) {
    const env = envOf(api);
    const root = getOrThrow(await env.absolutePath(args.path ?? ".", context));
    const found: string[] = [];
    const queue = [""];
    let visited = 0;
    while (queue.length > 0 && found.length < MAX_FIND && visited < MAX_VISITED) {
      const relative = queue.shift()!;
      const listed = await env.listDir(relative === "" ? root : posix.join(root, relative), context);
      if (!listed.ok) continue; // A folder it may not read: the rest still counts.
      for (const entry of listed.value) {
        visited++;
        const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
        if (entry.kind === "directory") {
          if (!SKIPPED.has(entry.name)) queue.push(path);
          continue;
        }
        if (matchesGlob(path, args.pattern) || matchesGlob(entry.name, args.pattern)) {
          found.push(path);
          if (found.length >= MAX_FIND) break;
        }
      }
    }
    const cut = found.length >= MAX_FIND || visited >= MAX_VISITED;
    if (found.length === 0) return text(`Nothing under ${root} matches ${args.pattern}.${cut ? " (The search stopped early.)" : ""}`);
    return text(`${found.sort().join("\n")}${cut ? "\n[The search stopped early: give a narrower folder or pattern.]" : ""}`);
  },
});

const grep = defineTool({
  name: "grep",
  description: "Search file contents for a regular expression, under a folder or in one file. Shows path:line:text. Respects .gitignore when ripgrep is there.",
  parameters: Type.Object({
    pattern: Type.String({ description: "A regular expression" }),
    path: Type.Optional(Type.String({ description: "A folder or a file (relative or absolute); default the working folder" })),
    glob: Type.Optional(Type.String({ description: 'Only files matching this glob, such as "*.ts"' })),
    ignoreCase: Type.Optional(Type.Boolean({ description: "Match without case" })),
  }),
  async execute(args, api, context) {
    const env = envOf(api);
    const where = getOrThrow(await env.absolutePath(args.path ?? ".", context));
    // The pattern goes after -e and the path after --: neither can be read as an option.
    const rg = ["rg", "--line-number", "--no-heading", "--color=never", "--max-columns=300", "--max-count=50"];
    if (args.ignoreCase) rg.push("--ignore-case");
    if (args.glob !== undefined) rg.push("--glob", args.glob);
    rg.push("-e", args.pattern, "--", where);
    const plain = ["grep", "-rnE", ...(args.ignoreCase ? ["-i"] : []), ...(args.glob !== undefined ? [`--include=${args.glob}`] : []), "-e", args.pattern, "--", where];

    const run = async (argv: string[]) => {
      let out = "";
      let cut = false;
      const result = await env.exec(
        argv,
        {
          cwd: env.cwd,
          inheritEnv: true,
          timeout: 60,
          onOutput: (chunk) => {
            if (out.length < MAX_GREP_BYTES) out += chunk;
            else cut = true;
          },
        },
        context,
      );
      return { result, out, cut };
    };

    let ran = await run(rg);
    // No ripgrep on this machine (127: command not found): grep does the same, more slowly.
    if (!ran.result.ok || ran.result.value.exitCode === 127) ran = await run(plain);
    if (!ran.result.ok) throw ran.result.error;
    const code = ran.result.value.exitCode;
    if (code === 1) return text(`No match for ${args.pattern} in ${where}.`);
    if (code !== 0) throw new Error(`Search failed (exit ${code}): ${ran.out.slice(0, 500)}`);
    const out = ran.out.length > MAX_GREP_BYTES ? ran.out.slice(0, MAX_GREP_BYTES) : ran.out;
    return text(`${out.trimEnd()}${ran.cut || ran.out.length > MAX_GREP_BYTES ? "\n[More matches cut: narrow the pattern, folder, or glob.]" : ""}`);
  },
});

/** `ls`, `find`, and `grep`: Pi's read-only search tools, for durable-pi agents. */
export const SearchTools = defineExtension({ name: "search-tools", tools: [ls, find, grep] });
