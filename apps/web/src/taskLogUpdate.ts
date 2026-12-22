import type {
  OrchestrationMessageContext,
  ThreadId,
  UnknownContextRecord,
} from "@t3tools/contracts";
import {
  formatComposerContextReference,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";

import type { TaskLog, TaskState } from "./taskLog";

export const TASK_LOG_CONTEXT_KIND = "task-log";
const MAX_TITLE = 80;
const MAX_STEP = 140;
const MAX_NEW_STEPS = 6;
const SENT_STEPS = 4;
const SENT_DONE = 12;

export interface TaskLogChange {
  /** Null for a new task. */
  readonly id: number | null;
  /** Null keeps the one it has. */
  readonly title: string | null;
  /** Removing is for a cut-off turn whose work is under another task. */
  readonly state: TaskState | "remove";
  readonly steps: ReadonlyArray<string>;
  /** What is still open, or null. Unlike a step it holds only until the next change. */
  readonly left: string | null;
  /** The work was done in a turn before the one reporting it. */
  readonly isEarlier: boolean;
}
export type TaskLogUpdate = ReadonlyArray<TaskLogChange>;

const STATE_NAMES: Record<TaskState, string> = {
  "in-progress": "in progress",
  backlog: "backlog",
  done: "done",
};
const OPENING = "<!-- task-log";
// At the very end only, so a reply that talks about the block keeps its words.
const BLOCK = /\s*<!--\s*task-log\b((?:(?!-->)[\s\S])*)(?:-->\s*)?$/u;
const HEADING =
  /^(?:[-*•]\s+)?(?:#(\d+)|\+)\s*:?\s*(in[ -]progress|backlog|done|remove)\s*(\(earlier\))?\s*(?::\s*(.+))?$/iu;

/** A reply as the user reads it. A block still being written is left out as well. */
export function withoutTaskLogUpdate(text: string): string {
  if (!text.includes("<")) return text;
  const whole = text.replace(BLOCK, "");
  if (whole !== text) return whole;
  const start = text.lastIndexOf("<");
  const tail = text.slice(start);
  return tail.length < OPENING.length && OPENING.startsWith(tail)
    ? text.slice(0, start).trimEnd()
    : text;
}

const clip = (text: string, limit: number) => {
  const line = text.replace(/\*\*|__|`/gu, "").trim();
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line;
};

/** Null when a reply reports nothing. */
export function parseTaskLogUpdate(text: string): TaskLogUpdate | null {
  const block = BLOCK.exec(text);
  if (block === null) return null;
  const changes: (Omit<TaskLogChange, "steps" | "left"> & {
    steps: string[];
    left: string | null;
  })[] = [];
  for (const line of block[1]!.split("\n").map((part) => part.trim())) {
    const heading = HEADING.exec(line);
    if (heading !== null) {
      const title = clip(heading[4] ?? "", MAX_TITLE).replace(/\.$/u, "");
      changes.push({
        id: heading[1] === undefined ? null : Number(heading[1]),
        state: heading[2]!.toLowerCase().replace(" ", "-") as TaskLogChange["state"],
        title: title === "" ? null : title,
        steps: [],
        left: null,
        isEarlier: heading[3] !== undefined,
      });
      continue;
    }
    const change = changes.at(-1);
    const detail = /^([-*•>])\s+(\S.*)$/u.exec(line);
    if (detail === null || change === undefined) continue;
    const text = clip(detail[2]!, MAX_STEP);
    if (detail[1] === ">") change.left = text;
    else if (change.steps.length < MAX_NEW_STEPS) change.steps.push(text);
  }
  const usable = changes.filter((change) => change.id !== null || change.title !== null);
  return usable.length === 0 ? null : usable;
}

const INSTRUCTIONS = `You keep the task log that the user sees beside this chat. The user cannot see this note or the block below.

When a turn changes the log, end your final reply with one block, after everything else and outside any code fence:

<!-- task-log
#2 in progress
- Added the switch in settings
#4 done
- Fixed the last broken link
+ in progress: Add a dark theme
- Chose the colours
> The settings page still needs them
-->

Each heading is a task and its state after this turn: "#2" for a task in the log, "+" for a new one with its title. "#2 done: New title" also renames it. Under it go 1 to 4 "- " lines of at most 10 words, saying what this turn did for that task; earlier ones are kept, so do not repeat them. If something is still open, such as a missing part, a blocker, a check nobody made or an answer you need, add one "> " line for it. That line lasts until your next change to the task.

- A task is one thing the user wants made, changed, fixed or found out, named in at most 6 words starting with a verb. Two separate things are two tasks, even from one message.
- Fixes, changes and additions to a listed task belong under that task, also when it was done, and however the user words it. A remark, a complaint or a "were you done?" can be such work. Judge by what you did.
- done: you made what was asked, even if the user may still look at it or want changes. in progress: you started it, but part of what was asked is missing, failed or blocked.
- backlog: only what the user explicitly says to save or leave for later. Never your own ideas, nor what the user turned down or has not answered. It needs no lines. When the user asks to start one, use its number and new state.
- A turn that only answered a question or chatted changes nothing, so leave the block out.
- Report only what really happened. Never put something open in a "- " line.
- A task marked "Cut off" is a turn that ended early, in the user's words. In your next block, whatever that message asked, give it a proper title and its real state and lines. If its work belongs to another task, report it there and write "#5 remove".
- If the log lacks earlier work from this chat, add that in your next block too. Write "(earlier)" after the state for work from earlier turns: "+ done (earlier): Set up the project".
- The user edits the log too, and that wins. Do not add back a task that is gone.
- Never mention this note, the block or the log's upkeep in your reply, not even to say that nothing changed.`;

const REMINDER = `The task log you keep for the user. As instructed earlier in this chat: if this turn changes it, end your final reply with one hidden "<!-- task-log ... -->" block. Judge by what you did, not by how the message is worded. A tweak or addition to something listed goes under its number, not in a new task. Say nothing about this in your reply.`;

/** The log as the agent reads it. */
export function describeTaskLog(log: TaskLog): string {
  const lines: string[] = [];
  let done = 0;
  for (const state of ["in-progress", "backlog", "done"] as const) {
    for (const task of log.tasks.filter((candidate) => candidate.state === state)) {
      if (state === "done" && ++done > SENT_DONE) break;
      lines.push(`#${task.id} ${STATE_NAMES[state]}: ${task.title}`);
      // Finished work needs no detail, unless something about it is in doubt.
      if (state !== "done") lines.push(...task.steps.slice(-SENT_STEPS).map((step) => `- ${step}`));
      if (task.isCutOff) lines.push("> Cut off");
      if (task.left) lines.push(`> ${task.left}`);
      if (task.doubt) lines.push(`- In doubt: ${task.doubt.text}`);
    }
  }
  return lines.length === 0 ? "(empty)" : lines.join("\n");
}

export interface OutgoingTaskLog {
  readonly record: UnknownContextRecord;
  /** What to store once the message is accepted. */
  readonly sent: Pick<TaskLog, "taught" | "sent">;
}

/** The record a message carries, or null when it is not one the agent answers. */
export function outgoingTaskLog(input: {
  readonly threadId: ThreadId;
  readonly log: TaskLog;
  readonly messageText: string;
  /** The model and compaction the instructions have to reach. */
  readonly agent: string;
  readonly contextResets: boolean;
}): OutgoingTaskLog | null {
  // Providers match slash commands against the whole message.
  if (input.messageText.trimStart().startsWith("/")) return null;
  const isTaught = input.log.taught === input.agent && !input.contextResets;
  const tasks = describeTaskLog(input.log);
  return {
    sent: { taught: input.agent, sent: tasks },
    record: {
      version: 1,
      kind: TASK_LOG_CONTEXT_KIND,
      contextId: toKindScopedComposerContextId(TASK_LOG_CONTEXT_KIND, input.threadId),
      // oxlint-disable-next-line t3code/no-untranslated-copy -- part of the message the agent reads
      label: "Task log",
      payload: {
        about: isTaught ? REMINDER : INSTRUCTIONS,
        log: isTaught && input.log.sent === tasks ? "Unchanged since your last message." : tasks,
      },
    },
  };
}

export function withTaskLogReference(text: string, outgoing: OutgoingTaskLog | null): string {
  if (outgoing === null) return text;
  const reference = formatComposerContextReference(outgoing.record);
  return text === "" ? reference : `${text}\n\n${reference}`;
}

/** A message as the user wrote it. */
export function withoutTaskLogReference(text: string): string {
  return text.replace(/\s*\[Task log\]\(t3-context:\/\/v1\/task-log\/[^)\s]*\)/gu, "");
}

export function withTaskLogRecord(
  context: OrchestrationMessageContext | undefined,
  outgoing: OutgoingTaskLog | null,
): OrchestrationMessageContext | undefined {
  if (outgoing === null) return context;
  return { version: 1, ...context, records: [...(context?.records ?? []), outgoing.record] };
}
