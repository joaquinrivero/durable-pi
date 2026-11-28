/**
 * Pi's project context for durable-pi agents, as Pi and Pi Pocket give it: the AGENTS.md (and CLAUDE.md) files from
 * Pi's folder and from the agent's folder up to the root, and the skills Pi would offer there. Both come from Pi's own
 * loaders (`loadProjectContextFiles`, `loadSkills`), from this machine's `~/.pi/agent`: each device has its own.
 *
 * Skills come from Pi's default places (Pi's `skills/` folder, `~/.agents/skills`, the project's `.pi/skills`) and the
 * paths in Pi's `skills` setting. The setting's patterns (`!glob`, `-path`, `+path`) are not applied here.
 * The agent reads a skill's SKILL.md with `read`, which read-only agents keep.
 */
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  formatSkillsForPrompt,
  getAgentDir,
  loadProjectContextFiles,
  loadSkills,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { defineExtension, section, type PromptInput } from "@earendil-works/pi-durable";

/** How long a folder's files and skills are kept before they are read again. */
const STALE_MS = 30_000;

type Loaded = { at: number; context?: string; skills?: string };

const cache = new Map<string, Loaded>();

/** Plain paths of Pi's `skills` setting, as Pi resolves them: `~/` from home, a relative one from Pi's folder. */
function settingPaths(cwd: string, agentDir: string): string[] {
  try {
    return SettingsManager.create(cwd, agentDir)
      .getSkillPaths()
      .map((each) => each.trim())
      .filter((each) => each !== "" && !/^[-+!]/.test(each) && !/[*?[]/.test(each))
      .map((each) => (each.startsWith("~/") ? join(homedir(), each.slice(2)) : resolve(agentDir, each)));
  } catch {
    return [];
  }
}

export function loadFor(cwd: string, now = Date.now()): Loaded {
  const cached = cache.get(cwd);
  if (cached !== undefined && now - cached.at < STALE_MS) return cached;

  const agentDir = getAgentDir();
  const loaded: Loaded = { at: now };

  try {
    const files = loadProjectContextFiles({ cwd, agentDir });
    if (files.length > 0)
      loaded.context = files.map((f) => `<file path="${f.path}">\n${f.content.trim()}\n</file>`).join("\n\n");
  } catch (error) {
    console.error(`[project-context] AGENTS.md files for ${cwd}: ${String(error)}`);
  }

  try {
    const { skills } = loadSkills({ cwd, agentDir, skillPaths: settingPaths(cwd, agentDir), includeDefaults: true });
    const text = formatSkillsForPrompt(skills, "read").trim();
    if (text !== "") loaded.skills = text;
  } catch (error) {
    console.error(`[project-context] skills for ${cwd}: ${String(error)}`);
  }

  cache.set(cwd, loaded);
  return loaded;
}

const cwdOf = (input: PromptInput) => input.env?.cwd ?? input.agent.cwd ?? process.cwd();

/** The `project_context` section (AGENTS.md files) and the `skills` section, rendered before each request. */
export const ProjectContext = defineExtension({
  name: "project-context",
  sections: [
    section("project_context", (input) => loadFor(cwdOf(input)).context),
    section("skills", (input) => loadFor(cwdOf(input)).skills, { tag: false }),
  ],
});
