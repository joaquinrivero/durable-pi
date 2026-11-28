import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { faux, tempStore, until } from "./helpers.js";
import { summarize } from "../src/approvals.js";

test("approvals: bash waits for a person; allowed it runs, denied it does not, and the agent hears why", async () => {
  const t = await tempStore({ approvals: true });
  const store = await t.open();
  try {
    await mkdir(join(t.work, "doomed"));
    const session = await store.create({ name: "Gate", cwd: t.work, model: faux });
    const { h, c } = await store.resolveAgent(session.id, "main");
    const waiting = async () => (await store.tree()).approvals ?? [];

    // Denied: the command waits, shows in the tree, and never runs.
    const first = await store.send(c, { content: "!rm -rf doomed", requestId: "gate-1" });
    await until(async () => (await waiting()).length === 1, 15000, "an approval");
    const [asked] = await waiting();
    assert.deepEqual([asked!.session, asked!.agentId, asked!.tool, asked!.summary], ["Gate", 1, "bash", "rm -rf doomed"]);
    assert.ok(store.approvals.answer(asked!.id, { allow: false, by: "Joaquin", reason: "not that folder" }));
    assert.equal((await store.settled(h, first.id as number, 20000)).status, "done");
    assert.ok(existsSync(join(t.work, "doomed")));
    assert.match(JSON.stringify((await store.entries(c, undefined, 5)).items), /Denied by Joaquin: not that folder/);
    assert.deepEqual(await waiting(), []);
    // Answered once: a second answer finds nothing.
    assert.equal(store.approvals.answer(asked!.id, { allow: true, by: "x" }), false);

    // Allowed: it runs.
    const second = await store.send(c, { content: "!rm -rf doomed", requestId: "gate-2" });
    await until(async () => (await waiting()).length === 1, 15000, "an approval");
    store.approvals.answer((await waiting())[0]!.id, { allow: true, by: "Joaquin" });
    assert.equal((await store.settled(h, second.id as number, 20000)).status, "done");
    assert.ok(!existsSync(join(t.work, "doomed")));
  } finally {
    await store.close();
    await t.cleanup();
  }
});

test("approvals: stopping the agent ends the wait", async () => {
  const t = await tempStore({ approvals: true });
  const store = await t.open();
  try {
    const session = await store.create({ name: "Stop", cwd: t.work, model: faux });
    const { c } = await store.resolveAgent(session.id, "main");
    await store.send(c, { content: "!echo hi", requestId: "stop-1" });
    await until(async () => ((await store.tree()).approvals ?? []).length === 1, 15000, "an approval");
    await store.abort(c, false);
    await until(async () => ((await store.tree()).approvals ?? []).length === 0, 15000, "the wait to end");
  } finally {
    await store.close();
    await t.cleanup();
  }
});

test("a summary is one line: the command, or the file a call writes", () => {
  assert.equal(summarize("bash", { command: "ls\n  -la" }), "ls -la");
  assert.equal(summarize("write", { path: "a.txt", content: "hello" }), "write a.txt (5 characters)");
  assert.equal(summarize("edit", { path: "b.ts" }), "edit b.ts");
});
