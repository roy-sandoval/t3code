import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  CommandId,
  MessageId,
  type ModelSelection,
  type ScopedThreadRef,
  type TurnItemId,
} from "@t3tools/contracts";
import { useEffect } from "react";

import { parseTaskLogCheck, taskLogCheckPrompt } from "../components/chat/taskLogCheck";
import {
  checksToRead,
  describeTaskRecord,
  isCompleteRecord,
  taskRecord,
  type RecordedCommand,
} from "../components/chat/taskLogRecord";
import { catchUpTaskLog, deriveTaskTurns, finalReply } from "../components/chat/threadTaskLog";
import {
  useQuietThreadProjection,
  useServerConfigs,
  useThreadShell,
  waitForThreadShell,
} from "../state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../state/environments";
import { orchestrationEnvironment } from "../state/orchestration";
import { serverEnvironment } from "../state/server";
import { threadEnvironment } from "../state/threads";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import {
  changeTaskLog,
  isTaskLogChecker,
  readTaskLog,
  settleTaskLogCheck,
  taskLogCheckerId,
  useTaskLog,
} from "../taskLog";
import { withoutTaskLogUpdate } from "../taskLogUpdate";

// One try per check until the window reloads, so a refused send cannot loop.
const sent = new Set<string>();

/** A check without some output is better than none. */
const READ_OUTPUT_MS = 10_000;

const RUNTIME_MODE = "approval-required" as const;

/** The model that names threads, which also checks this one's tasks, or null where it cannot. */
function useCheckerModel(threadRef: ScopedThreadRef): ModelSelection | null {
  const { environmentId, threadId } = threadRef;
  const shell = useThreadShell(threadRef);
  const capabilities = useServerConfigs().get(environmentId)?.environment.capabilities;
  const model = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
  )?.textGenerationModelSelection;
  // A text generator only has an API, so it cannot run a side chat.
  const modelCanChat =
    useEnvironmentProvidersIgnoringCheckedAt()
      .get(environmentId)
      ?.some((provider) => provider.instanceId === model?.instanceId && provider.enabled) === true;
  return model !== undefined &&
    modelCanChat &&
    shell !== null &&
    shell.archivedAt === null &&
    shell.lineage.sideChat !== true &&
    shell.lineage.relationshipToParent !== "subagent" &&
    capabilities?.sideChats === true &&
    // Without it each check would replay the whole thread to the model.
    capabilities.freshContext === true &&
    !isTaskLogChecker(threadId)
    ? model
    : null;
}

/**
 * Adds each finished turn's report to the thread's task log. When a finished task comes with a
 * claim that tests or a build passed, the model that names threads compares it with what T3 Code
 * recorded. It does so in one side chat per thread, which clients keep out of the sidebar, and in
 * a fresh session each time, so it never reads the thread's history.
 */
export function useTaskLogKeeper(threadRef: ScopedThreadRef): void {
  const { environmentId, threadId } = threadRef;
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const log = useTaskLog(threadId);
  const model = useCheckerModel(threadRef);
  const { toCheck } = log;

  const checkerRef = scopeThreadRef(environmentId, taskLogCheckerId(threadId));
  const checker = useThreadShell(toCheck === null ? null : checkerRef);
  const checkerProjection =
    useQuietThreadProjection(checker === null ? null : checkerRef)?.projection ?? null;
  const messageId = toCheck === null ? null : MessageId.make(`task-log-check-${toCheck}`);
  const run = checkerProjection?.runs.find((candidate) => candidate.userMessageId === messageId);
  const asksForApproval = checker?.hasPendingApprovals === true;

  const forkSideChat = useOrchestrationCommand(threadEnvironment.forkSideChat, {
    reportFailure: false,
  });
  const setRuntimeMode = useOrchestrationCommand(threadEnvironment.setRuntimeMode, {
    reportFailure: false,
  });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const readTurnItem = useAtomQueryRunner(orchestrationEnvironment.turnItem, {
    reportFailure: false,
    reportDefect: false,
  });

  const send = async (selection: ModelSelection, id: MessageId, text: string): Promise<boolean> => {
    if (checker === null) {
      const fork = await forkSideChat({
        environmentId,
        input: {
          commandId: CommandId.make(`task-log-fork-${threadId}`),
          sourceThreadId: threadId,
          targetThreadId: checkerRef.threadId,
          // oxlint-disable-next-line t3code/no-untranslated-copy -- stored on the server as the thread title, shared by every viewer
          title: "Task log",
        },
      });
      // Deleting the side chat leaves its id taken, which turns checking off there.
      if (fork._tag === "Failure" || !(await waitForThreadShell(checkerRef))) return false;
    }
    if (checker?.runtimeMode !== RUNTIME_MODE) {
      const mode = await setRuntimeMode({
        environmentId,
        input: {
          threadId: checkerRef.threadId,
          runtimeMode: RUNTIME_MODE,
          createdAt: new Date().toISOString(),
        },
      });
      if (mode._tag === "Failure") return false;
    }
    const turn = await startTurn({
      environmentId,
      input: {
        // Fixed ids: the server answers a repeat, from this window or another, without a new run.
        commandId: CommandId.make(id),
        threadId: checkerRef.threadId,
        message: { messageId: id, role: "user", text, attachments: [] },
        modelSelection: selection,
        runtimeMode: RUNTIME_MODE,
        interactionMode: "default",
        freshContext: true,
        createdAt: new Date().toISOString(),
      },
    });
    return turn._tag === "Success";
  };
  // The thread arrives without command output, so read what the check needs.
  const readOutputs = async (commands: ReadonlyArray<RecordedCommand>) => {
    const outputs = new Map<TurnItemId, string>();
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(), READ_OUTPUT_MS);
    await Promise.all(
      commands.map(async ({ id, revision }) => {
        const result = await readTurnItem(
          { environmentId, input: { threadId, itemId: id, revision } },
          { signal: late.signal },
        );
        const item = result._tag === "Success" ? result.value.item : null;
        if (item?.type === "command_execution" && item.output !== undefined) {
          outputs.set(id, item.output);
        }
      }),
    );
    clearTimeout(timer);
    return outputs;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a turn ending on the server, not a click here, is what brings the agent's report
  useEffect(() => {
    if (projection === null || isTaskLogChecker(threadId)) return;
    const current = readTaskLog(threadId);
    if (catchUpTaskLog(current, projection) === current) return;
    // Another window may have written since, so this starts from what is stored.
    changeTaskLog(threadId, (stored) => catchUpTaskLog(stored, projection));
  }, [projection, threadId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the check starts and ends with turns on the server, not with a click here
  useEffect(() => {
    if (toCheck === null || messageId === null || model === null || projection === null) return;
    const turn = deriveTaskTurns(projection).find((candidate) => candidate.id === toCheck);
    if (turn === undefined) return settleTaskLogCheck(threadId, toCheck, null);
    const record = taskRecord(projection, turn);
    if (run !== undefined && run.completedAt !== null) {
      const answer = run.status === "completed" ? finalReply(checkerProjection!, run.id) : "";
      const doubt = parseTaskLogCheck(answer, isCompleteRecord(record));
      return settleTaskLogCheck(threadId, toCheck, doubt);
    }
    if (run !== undefined) {
      // It was told not to use tools; do not leave the thread flagged as waiting for the user.
      const key = `interrupt-${messageId}`;
      if (!asksForApproval || sent.has(key)) return;
      sent.add(key);
      void interruptTurn({
        environmentId,
        input: { threadId: checkerRef.threadId, runId: run.id },
      });
      return;
    }
    // An existing checker may already hold this check; wait for its history before asking.
    if (sent.has(messageId) || (checker !== null && checkerProjection === null)) return;
    sent.add(messageId);
    const reply = withoutTaskLogUpdate(finalReply(projection, toCheck));
    void readOutputs(checksToRead(record))
      .then((outputs) =>
        send(model, messageId, taskLogCheckPrompt(reply, describeTaskRecord(record, outputs))),
      )
      .then((accepted) => {
        if (!accepted) settleTaskLogCheck(threadId, toCheck, null);
      });
  });
}
