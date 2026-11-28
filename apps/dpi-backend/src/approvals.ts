/**
 * Approvals: before an agent's `bash`, `write`, or `edit` runs, it waits for a person to allow or deny it, as Pi
 * Pocket's approvals do. Waiting approvals show in the device's tree (`GET /v1/tree`, the device's events), and a
 * person answers with `POST /v1/approvals/:id`.
 *
 * The wait is in memory, as Pi Pocket's is: a restart while a call waits cuts the call off, and the agent hears so.
 * An answer is kept in the tool task's memo, so a recovery of that same call does not ask again.
 * Stopping the agent stops the wait.
 */
import { randomUUID } from "node:crypto";
import { defineExtension, hook, ToolTask, type Extension } from "@earendil-works/pi-durable";

/** The tools that run commands or change files. Read-only agents are never offered them. */
export const GATED = new Set(["bash", "write", "edit"]);

export type Approval = {
  id: string;
  sessionId: string;
  session: string;
  agentId: number;
  tool: string;
  /** What the call would do, in one line: the command, or the file it writes. */
  summary: string;
  at: number;
};

export type Answer = { allow: boolean; by: string; reason?: string };

export class Approvals {
  readonly #pending = new Map<string, { approval: Approval; resolve: (answer: Answer) => void }>();

  constructor(private readonly notify: () => void) {}

  list(): Approval[] {
    return [...this.#pending.values()].map((p) => p.approval).sort((a, b) => a.at - b.at);
  }

  /** Waits for a person's answer, or for `signal` (the agent stopped). */
  ask(asked: Omit<Approval, "id" | "at">, signal: AbortSignal | undefined): Promise<Answer> {
    const approval: Approval = { ...asked, id: randomUUID(), at: Date.now() };
    return new Promise<Answer>((resolve, reject) => {
      const done = () => {
        this.#pending.delete(approval.id);
        signal?.removeEventListener("abort", aborted);
        this.notify();
      };
      const aborted = () => {
        done();
        reject(signal?.reason ?? new Error("Stopped while it waited for approval"));
      };
      if (signal?.aborted) return aborted();
      signal?.addEventListener("abort", aborted, { once: true });
      this.#pending.set(approval.id, {
        approval,
        resolve: (answer) => {
          done();
          resolve(answer);
        },
      });
      this.notify();
    });
  }

  /** Answers one approval; false when none waits with that id (answered already, or stopped). */
  answer(id: string, answer: Answer): boolean {
    const pending = this.#pending.get(id);
    if (pending === undefined) return false;
    pending.resolve(answer);
    return true;
  }
}

/** One line of what a call would do. */
export function summarize(tool: string, args: Record<string, unknown>): string {
  const line = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
  if (tool === "bash") return line(args.command);
  if (tool === "write") return `write ${line(args.path)} (${String(args.content ?? "").length} characters)`;
  if (tool === "edit") return `edit ${line(args.path)}`;
  return `${tool} ${line(JSON.stringify(args))}`;
}

/** The hook that asks, for the agents of one session. Off when `enabled()` is false. */
export function createApprovalGate(
  approvals: Approvals,
  session: { id: string; name: () => string },
  enabled: () => boolean,
): Extension {
  return defineExtension({
    name: "approvals",
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call, api, ctx) => {
          if (!GATED.has(call.name) || !enabled()) return;
          let answer = await api.memo<Answer>("approval", ctx);
          if (answer === undefined) {
            const asked = await approvals.ask(
              {
                sessionId: session.id,
                session: session.name(),
                agentId: Number(api.conversationId),
                tool: call.name,
                summary: summarize(call.name, (call.arguments ?? {}) as Record<string, unknown>),
              },
              ctx.abortSignal,
            );
            answer = await api.memo<Answer>("approval", asked, ctx);
          }
          if (!answer.allow)
            return {
              block: `Denied by ${answer.by}${answer.reason ? `: ${answer.reason}` : ""}. Do not try another way to do it; say what you wanted to do and ask.`,
            };
        },
      }),
    ],
  });
}
