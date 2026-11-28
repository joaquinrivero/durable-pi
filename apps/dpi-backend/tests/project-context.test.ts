import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Pi's folder for this test alone: a global AGENTS.md and one skill.
const agentDir = mkdtempSync(join(tmpdir(), "dpi-agent-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
writeFileSync(join(agentDir, "AGENTS.md"), "Global rule: be brief.\n");
mkdirSync(join(agentDir, "skills", "release-notes"), { recursive: true });
writeFileSync(
  join(agentDir, "skills", "release-notes", "SKILL.md"),
  "---\nname: release-notes\ndescription: Write release notes from git history.\n---\n\nSteps…\n",
);

// A project with its own AGENTS.md.
const project = mkdtempSync(join(tmpdir(), "dpi-project-"));
writeFileSync(join(project, "AGENTS.md"), "Project rule: run npm test.\n");

const { loadFor } = await import("../src/project-context.js");

test("an agent gets Pi's AGENTS.md files and skills for its folder", () => {
  const loaded = loadFor(project);

  assert.match(loaded.context ?? "", /Global rule: be brief\./);
  assert.match(loaded.context ?? "", /Project rule: run npm test\./);
  assert.match(loaded.skills ?? "", /release-notes/);
  assert.match(loaded.skills ?? "", /Write release notes from git history\./);
  assert.match(loaded.skills ?? "", /SKILL\.md/);
});

test("a folder with nothing of its own still gets Pi's global ones", () => {
  const empty = mkdtempSync(join(tmpdir(), "dpi-empty-"));
  const loaded = loadFor(empty);

  assert.doesNotMatch(loaded.context ?? "", /Project rule/);
  assert.match(loaded.context ?? "", /Global rule/);
});
