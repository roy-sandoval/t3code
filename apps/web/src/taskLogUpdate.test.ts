import { ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import { expect, it } from "vite-plus/test";

import {
  addTask,
  applyTaskLogUpdate,
  changeTaskLog,
  editTask,
  EMPTY_TASK_LOG,
  readTaskLog,
  removeTask,
  removeTaskLog,
  settleTaskLogCheck,
  type TaskLog,
} from "./taskLog";
import {
  describeTaskLog,
  outgoingTaskLog,
  parseTaskLogUpdate,
  withoutTaskLogReference,
  withoutTaskLogUpdate,
  withTaskLogReference,
} from "./taskLogUpdate";

const threadId = ThreadId.make("thread");
const run = (id: string) => RunId.make(id);
const opus = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-6" };
const gpt = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.3-astra" };
const block = (...lines: string[]) => `Done.\n\n<!-- task-log\n${lines.join("\n")}\n-->`;
const apply = (log: TaskLog, id: string, model: typeof opus, ...lines: string[]) =>
  applyTaskLogUpdate(
    log,
    { id: run(id), models: [model], completedAt: `at ${id}` },
    parseTaskLogUpdate(block(...lines))!,
  );

it("reads the block that ends a reply, and hides it", () => {
  const text = block(
    "#2 in progress",
    "- Added the **switch**",
    "> Needs a label",
    "#4 done: Fix the links.",
    "+ backlog: Add a dark theme",
    "+ done (earlier): Set up the project",
    "+ done",
    "- a step of nothing",
  );
  expect(parseTaskLogUpdate(text)).toEqual([
    {
      id: 2,
      title: null,
      state: "in-progress",
      steps: ["Added the switch"],
      left: "Needs a label",
      isEarlier: false,
    },
    { id: 4, title: "Fix the links", state: "done", steps: [], left: null, isEarlier: false },
    {
      id: null,
      title: "Add a dark theme",
      state: "backlog",
      steps: [],
      left: null,
      isEarlier: false,
    },
    {
      id: null,
      title: "Set up the project",
      state: "done",
      steps: [],
      left: null,
      isEarlier: true,
    },
  ]);
  expect(withoutTaskLogUpdate(text)).toBe("Done.");
});

it("never shows a block that is still being written, and leaves other text alone", () => {
  const text = block("#2 done", "- a -> b");
  for (let end = text.indexOf("<") + 1; end <= text.length; end += 1) {
    expect(withoutTaskLogUpdate(text.slice(0, end))).toBe("Done.");
  }
  for (const other of [
    "a < b",
    "Use `<!-- note -->` here",
    "```html\n<!-- task-log\n#1 done\n-->\n```\nThat is the block.",
  ]) {
    expect(withoutTaskLogUpdate(other)).toBe(other);
    expect(parseTaskLogUpdate(other)).toBeNull();
  }
});

it("keeps a task's steps, and what is open only until its next change", () => {
  let log = apply(
    EMPTY_TASK_LOG,
    "one",
    opus,
    "+ in progress: Add a form",
    "- Built it",
    "> Untested",
  );
  expect(log.tasks[0]).toMatchObject({ id: 1, steps: ["Built it"], left: "Untested" });
  log = apply(log, "two", gpt, "#1 done", "- Built it", "- Tested it");
  expect(log.tasks).toEqual([
    {
      id: 1,
      title: "Add a form",
      state: "done",
      steps: ["Built it", "Tested it"],
      models: [opus, gpt],
      run: "two",
      at: "at two",
    },
  ]);
  // The same reply again, and a number that is not in the log.
  expect(apply(log, "two", gpt, "#1 backlog")).toBe(log);
  expect(apply(log, "three", gpt, "#9 done").tasks).toEqual(log.tasks);
  expect(apply(log, "three", gpt, "#1 remove").tasks).toEqual(log.tasks);
  // A new task under a title that is already there, and work this model did not do.
  log = apply(log, "four", gpt, "+ done: add a form", "+ done (earlier): Set up");
  // When earlier work was done is not known either.
  expect(log.tasks.map((task) => [task.id, task.models.length, task.at])).toEqual([
    [2, 0, undefined],
    [1, 2, "at four"],
  ]);
});

it("keeps the user's changes, and tells the agent of them", () => {
  removeTaskLog(threadId);
  changeTaskLog(threadId, (log) =>
    apply(log, "one", opus, "+ done: Add a form", "+ in progress: Add a map", "+ done: Add a menu"),
  );
  addTask(threadId, "Add a print view", "backlog");
  editTask(threadId, 1, { title: "Build the form" });
  editTask(threadId, 1, { state: "in-progress" });
  removeTask(threadId, 2);
  const log = readTaskLog(threadId);
  expect(describeTaskLog(log)).toBe(
    "#1 in progress: Build the form\n#4 backlog: Add a print view\n#3 done: Add a menu",
  );
  expect(apply(log, "two", opus, "#2 done").tasks).toHaveLength(3);
});

it("puts a check's doubt on the turn's finished tasks until the user moves them", () => {
  removeTaskLog(threadId);
  const doubt = { kind: "conflict" as const, text: "Says tests pass, but 2 failed" };
  changeTaskLog(threadId, (log) => ({
    ...apply(log, "one", opus, "+ done: Add a form", "+ backlog: Add a map"),
    toCheck: run("one"),
  }));
  settleTaskLogCheck(threadId, run("other"), doubt);
  expect(readTaskLog(threadId).toCheck).toBe("one");
  settleTaskLogCheck(threadId, run("one"), doubt);
  expect(describeTaskLog(readTaskLog(threadId))).toBe(
    `#2 backlog: Add a map\n#1 done: Add a form\n- In doubt: ${doubt.text}`,
  );
  editTask(threadId, 1, { state: "in-progress" });
  expect(readTaskLog(threadId)).toMatchObject({ toCheck: null });
  expect(readTaskLog(threadId).tasks[0]).not.toHaveProperty("doubt");
});

it("explains the log once per agent, then only reminds it", () => {
  const send = (
    log: TaskLog,
    over: { agent?: string; contextResets?: boolean; text?: string } = {},
  ) =>
    outgoingTaskLog({
      threadId,
      log,
      messageText: over.text ?? "Hi",
      agent: over.agent ?? "opus",
      contextResets: over.contextResets ?? false,
    });
  const first = send(EMPTY_TASK_LOG)!;
  const text = withTaskLogReference("Hi", first);
  const provided = projectComposerContextForProvider({ text, records: [first.record] });
  expect(provided).toContain("You keep the task log");
  expect(provided).toContain("(empty)");
  expect(withoutTaskLogReference(text)).toBe("Hi");

  const taught = { ...EMPTY_TASK_LOG, ...first.sent };
  const later = send(taught)!;
  expect(later.record).toMatchObject({
    payload: {
      about: expect.stringMatching(/^The task log you keep/u),
      log: "Unchanged since your last message.",
    },
  });
  expect(send(taught, { agent: "gpt" })!.record).toEqual(first.record);
  expect(send(taught, { contextResets: true })!.record).toEqual(first.record);
  const changed = apply(taught, "one", opus, "+ done: Add a form");
  expect(send(changed)!.record).toMatchObject({ payload: { log: "#1 done: Add a form" } });
  expect(send(EMPTY_TASK_LOG, { text: "/compact" })).toBeNull();
});
