import {
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { makeThreadProjectionFixture } from "../../test-fixtures";
import { EMPTY_TASK_LOG } from "../../taskLog";
import { outgoingTaskLog, withTaskLogReference } from "../../taskLogUpdate";
import { catchUpTaskLog, claimsPassingCheck, deriveTaskTurns } from "./threadTaskLog";

const base = makeThreadProjectionFixture();
const threadId = base.thread.id;
const at = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
const CLAUDE = ProviderInstanceId.make("claudeAgent");
const CODEX = ProviderInstanceId.make("codex");

const outgoing = outgoingTaskLog({
  threadId,
  log: EMPTY_TASK_LOG,
  messageText: "",
  agent: "a",
  contextResets: false,
})!;

const run = (
  id: string,
  ordinal: number,
  model: OrchestrationV2Run["modelSelection"],
  status: OrchestrationV2Run["status"] = "completed",
): OrchestrationV2Run => ({
  id: RunId.make(id),
  threadId,
  ordinal,
  providerInstanceId: model.instanceId,
  modelSelection: model,
  providerThreadId: null,
  userMessageId: MessageId.make(`${id}-user`),
  rootNodeId: null,
  activeAttemptId: null,
  status,
  requestedAt: at,
  startedAt: at,
  completedAt: at,
  checkpointId: null,
  contextHandoffId: null,
});

const message = (
  runId: string,
  text: string,
  options: { id?: string; createdBy?: "user" | "agent"; hasLog?: boolean } = {},
): OrchestrationV2TurnItem => ({
  id: TurnItemId.make(options.id ?? `${runId}-user`),
  threadId,
  runId: RunId.make(runId),
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed",
  title: null,
  startedAt: at,
  completedAt: at,
  updatedAt: at,
  type: "user_message",
  messageId: MessageId.make(options.id ?? `${runId}-user`),
  text: options.hasLog ? withTaskLogReference(text, outgoing) : text,
  ...(options.hasLog ? { context: { version: 1 as const, records: [outgoing.record] } } : {}),
  attachments: [],
  inputIntent: options.id === undefined ? "turn_start" : "steer",
  createdBy: options.createdBy ?? "user",
  creationSource: "web",
});

const subagent: OrchestrationV2Subagent = {
  id: NodeId.make("sub"),
  threadId,
  runId: RunId.make("one"),
  parentNodeId: NodeId.make("root"),
  origin: "app_owned",
  createdBy: "agent",
  driver: ProviderDriverKind.make("codex"),
  providerInstanceId: CODEX,
  providerThreadId: null,
  childThreadId: null,
  nativeTaskRef: null,
  prompt: "Review it",
  title: "Review",
  model: "gpt-5.4",
  executedModel: "gpt-5.5",
  status: "completed",
  result: null,
  startedAt: at,
  completedAt: at,
  updatedAt: at,
};

const opus = { instanceId: CLAUDE, model: "claude-opus-4-6" };
const gpt = { instanceId: CODEX, model: "gpt-5.4" };

const reply = (runId: string, text: string): OrchestrationV2ConversationMessage => ({
  id: MessageId.make(`${runId}-reply`),
  threadId,
  runId: RunId.make(runId),
  nodeId: null,
  role: "assistant",
  text,
  attachments: [],
  streaming: false,
  createdBy: "agent",
  creationSource: "provider",
  createdAt: at,
  updatedAt: at,
});
const command = (runId: string): OrchestrationV2TurnItem => ({
  id: TurnItemId.make(`${runId}-command`),
  threadId,
  runId: RunId.make(runId),
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 2,
  status: "completed",
  title: null,
  startedAt: at,
  completedAt: at,
  updatedAt: at,
  type: "command_execution",
  input: "ls",
});

it("credits a turn to its model and subagents, and a woken turn to the message before it", () => {
  const turns = deriveTaskTurns({
    ...base,
    runs: [
      run("woken", 2, gpt, "running"),
      run("one", 1, opus),
      run("gone", 3, gpt, "rolled_back"),
    ],
    turnItems: [
      message(
        "one",
        "Build\n\n[Purpose and key notes](t3-context://v1/thread-notes/thread-notes_a)",
        { hasLog: true },
      ),
      message("woken", "Task finished", { createdBy: "agent" }),
    ],
    subagents: [subagent],
  });
  expect(turns).toMatchObject([
    {
      id: "one",
      text: "Build",
      hasLog: true,
      phase: "completed",
      worked: true,
      models: [
        { instanceId: CLAUDE, selection: opus },
        { instanceId: CODEX, model: "gpt-5.5" },
      ],
    },
    { id: "woken", text: "Build", hasLog: true, phase: "live", worked: false },
  ]);
});

it("adds each finished turn's report once, oldest first", () => {
  const projection = {
    ...base,
    runs: [run("one", 1, opus), run("two", 2, gpt), run("three", 3, gpt, "running")],
    turnItems: [message("one", "Add a switch"), message("two", "Fix it"), message("three", "More")],
    messages: [
      reply("one", "Added.\n\n<!-- task-log\n+ in progress: Add a switch\n- Added it\n-->"),
      reply("two", "All tests pass.\n\n<!-- task-log\n#1 done\n- Fixed it\n-->"),
      reply("three", "Hm.\n\n<!-- task-log\n+ done: Not yet\n-->"),
    ],
  };
  const log = catchUpTaskLog(EMPTY_TASK_LOG, projection);
  expect(log).toMatchObject({
    tasks: [
      {
        id: 1,
        title: "Add a switch",
        state: "done",
        steps: ["Added it", "Fixed it"],
        models: [{ instanceId: CLAUDE }, { instanceId: CODEX }],
        run: "two",
      },
    ],
    // It says tests passed, so its claim is worth a check.
    toCheck: "two",
  });
  expect(catchUpTaskLog(log, projection)).toBe(log);
  // A task the user removed does not come back with the history.
  expect(catchUpTaskLog({ ...log, tasks: [] }, projection).tasks).toEqual([]);
});

it("keeps cut-off work in sight until a later report says what became of it", () => {
  const stoppedTurn = {
    ...base,
    runs: [run("one", 1, opus, "interrupted"), run("chat", 2, opus, "failed")],
    turnItems: [
      message("one", "please add a dark theme to it", { hasLog: true }),
      command("one"),
      message("chat", "what is this?", { hasLog: true }),
    ],
  };
  const stopped = catchUpTaskLog(EMPTY_TASK_LOG, stoppedTurn);
  expect(stopped.tasks).toMatchObject([
    { id: 1, title: "Add a dark theme to it", state: "in-progress", isCutOff: true, run: "one" },
  ]);
  expect(catchUpTaskLog(stopped, stoppedTurn)).toBe(stopped);

  const later = (report: string) =>
    catchUpTaskLog(stopped, {
      ...stoppedTurn,
      runs: [...stoppedTurn.runs, run("two", 3, opus)],
      messages: [reply("two", `Done.\n<!-- task-log\n${report}\n-->`)],
    }).tasks.map((task) => [task.title, task.state, task.isCutOff ?? false]);
  expect(later("+ done: Add a menu")).toEqual([
    ["Add a menu", "done", false],
    ["Add a dark theme to it", "in-progress", true],
  ]);
  expect(later("#1 done: Add a dark theme")).toEqual([["Add a dark theme", "done", false]]);
  expect(later("+ done: Add themes\n#1 remove")).toEqual([["Add themes", "done", false]]);
});

it("only takes a passing test or build for a claim worth checking", () => {
  for (const claim of [
    "All 12 tests pass.",
    "The build finished without errors",
    "Fixed it. Lint is clean and `vp build` succeeded.",
  ]) {
    expect(claimsPassingCheck(claim)).toBe(true);
  }
  for (const other of [
    "I built the page. It looks clean.",
    "Open it in a browser to check it",
    "I have not run the tests.",
  ]) {
    expect(claimsPassingCheck(other)).toBe(false);
  }
});
