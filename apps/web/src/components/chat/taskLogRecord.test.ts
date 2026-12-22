import { RunId, TurnItemId, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { makeThreadProjectionFixture } from "../../test-fixtures";
import { checksToRead, describeTaskRecord, outputResult, taskRecord } from "./taskLogRecord";
import type { TaskTurn } from "./threadTaskLog";

const base = makeThreadProjectionFixture();
const at = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
const one = RunId.make("one");

const common = (id: string, status: OrchestrationV2TurnItem["status"] = "completed") => ({
  id: TurnItemId.make(id),
  threadId: base.thread.id,
  runId: one,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status,
  title: null,
  startedAt: at,
  completedAt: at,
  updatedAt: at,
});
const command = (
  id: string,
  input: string,
  status?: OrchestrationV2TurnItem["status"],
): OrchestrationV2TurnItem => ({ ...common(id, status), type: "command_execution", input });

const turn: TaskTurn = {
  id: one,
  text: "Fix it",
  hasLog: true,
  phase: "completed",
  worked: true,
  hasSubagents: false,
  models: [],
  startedAt: null,
  completedAt: null,
};

it("records what ran and how it ended, with the output of its tests", () => {
  const record = taskRecord(
    {
      ...base,
      turnItems: [
        command("prepare", "Preparing workspace"),
        command("list", "ls"),
        command("broken", "cat missing", "failed"),
        command("script", "python3 - <<'EOF'\nprint('run the tests')\nEOF\necho hi"),
        command("test", `cd app; vp test run | tail -5; ${"ls; ".repeat(99)}`),
        command("late", "vp build"),
        { ...command("other", "rm -rf x"), runId: RunId.make("two") },
        { ...common("edit"), type: "file_change", fileName: "/work/app/src/Sidebar.tsx" },
        { ...common("refused", "failed"), type: "file_change", fileName: "/work/app/No.tsx" },
      ],
    },
    turn,
  );
  expect(checksToRead(record).map(({ id }) => id)).toEqual(["test", "late"]);
  expect(
    describeTaskRecord(record, new Map([[TurnItemId.make("test"), "Tests 2 failed | 3 passed\n"]])),
  ).toBe(
    [
      "COMPLETE: every command is listed.",
      "Files edited: src/Sidebar.tsx",
      "Commands, in order, with the output of tests, checks and builds only:",
      "- [finished] ls",
      "- [failed] cat missing",
      "- [finished] python3 - <<… echo hi",
      "- [finished] vp test run | tail -5",
      "    > Tests 2 failed | 3 passed",
      "- [finished] vp build",
      "    output not available",
    ].join("\n"),
  );
});

it("says when the record cannot show everything", () => {
  const folded = {
    ...command("folded", "ls"),
    deferredWork: { cursor: "c", itemCount: 200, lastOrdinal: 9 },
  };
  const record = taskRecord({ ...base, turnItems: [folded] }, turn);
  expect(describeTaskRecord(record, new Map())).toContain("INCOMPLETE: 200 more steps");
  expect(describeTaskRecord({ ...record, unloaded: 0, hasSubagents: true }, new Map())).toContain(
    "INCOMPLETE: what subagents ran",
  );
  const long = { ...record.commands[0]!, text: "x".repeat(5_000) };
  expect(
    describeTaskRecord({ ...record, unloaded: 0, commands: [long, long, long] }, new Map()),
  ).toContain("INCOMPLETE: 1 earlier commands");
  expect(describeTaskRecord({ ...record, unloaded: 0, commands: [] }, new Map())).toBe(
    "COMPLETE: every command is listed.\nNo commands were run.",
  );
});

it("keeps the lines that show a result, wherever the tool printed them", () => {
  const noise = Array.from({ length: 30 }, (_, index) => `line ${index}`);
  expect(
    outputResult(
      ["\u001b[31mTests  1 failed\u001b[39m", ...noise, "Shell cwd was reset to /x"].join("\n"),
    ),
  ).toEqual(["Tests 1 failed", "line 27", "line 28", "line 29"]);
});
