import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import { turnItemIsWorkspacePreparation } from "@t3tools/client-runtime/state/turn-item-presentation";
import type {
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  ProviderInstanceId,
  RunId,
} from "@t3tools/contracts";
import { parseAssistantCitationHref } from "@t3tools/shared/assistantCitations";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";

import {
  modelKey,
  type TaskLog,
  type TaskModel,
  addCutOffTurn,
  applyTaskLogUpdate,
} from "../../taskLog";
import {
  parseTaskLogUpdate,
  TASK_LOG_CONTEXT_KIND,
  withoutTaskLogUpdate,
} from "../../taskLogUpdate";
import { THREAD_NOTES_CONTEXT_KIND } from "../../threadNotes";
import { taskLogTitle } from "./taskLogTitle";

type Phase = "live" | "completed" | "stopped";

/** One turn of a thread's agent, as the task log needs it. */
export interface TaskTurn {
  readonly id: RunId;
  /** What the user asked. A turn the agent was woken for continues the message before it. */
  readonly text: string;
  /** Whether that message gave the agent the log to keep. */
  readonly hasLog: boolean;
  readonly phase: Phase;
  /** Whether an agent did more than reply. */
  readonly worked: boolean;
  readonly hasSubagents: boolean;
  /** The thread's own agent first, then its subagents. */
  readonly models: ReadonlyArray<TaskModel>;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

/** A message of only attachments. Stored, so it stays as it was written. */
const UNTITLED = "Work on an attachment";

const WORK_ITEM_TYPES: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "command_execution",
  "dynamic_tool",
  "file_change",
  "file_search",
  "proposed_plan",
  "subagent",
  "todo_list",
  "web_search",
] as const);

function phaseOf(status: OrchestrationV2Run["status"]): Phase {
  switch (status) {
    case "preparing":
    case "queued":
    case "starting":
    case "running":
    case "waiting":
      return "live";
    case "completed":
      return "completed";
    default:
      return "stopped";
  }
}

function userText(text: string): string {
  return replaceComposerContextReferences(text, (reference) =>
    reference.kind === THREAD_NOTES_CONTEXT_KIND || reference.kind === TASK_LOG_CONTEXT_KIND
      ? ""
      : reference.label,
  )
    .replace(/\[[^\]]*\]\((t3-citation:[^)\s]+)\)/gu, (source, href: string) => {
      const citation = parseAssistantCitationHref(href);
      return citation === null ? source : `“${citation.text.trim()}” ${citation.comment ?? ""}\n`;
    })
    .trim();
}

function reportedModels(projection: ThreadStructure): ReadonlyMap<RunId, string> {
  const runIdByAttempt = new Map(projection.attempts.map((attempt) => [attempt.id, attempt.runId]));
  const reported = new Map<RunId, { ordinal: number; model: string }>();
  for (const turn of projection.providerTurns) {
    const runId = turn.runAttemptId === null ? undefined : runIdByAttempt.get(turn.runAttemptId);
    if (runId === undefined || turn.model === undefined) continue;
    if (turn.ordinal >= (reported.get(runId)?.ordinal ?? 0)) {
      reported.set(runId, { ordinal: turn.ordinal, model: turn.model });
    }
  }
  return new Map([...reported].map(([runId, { model }]) => [runId, model]));
}

/** The thread's turns, oldest first. The server sends only recent ones. */
export function deriveTaskTurns(projection: ThreadStructure): ReadonlyArray<TaskTurn> {
  const prompts = new Map<string, Extract<OrchestrationV2TurnItem, { type: "user_message" }>>();
  const worked = new Set<RunId>();
  for (const item of projection.turnItems) {
    if (item.type === "user_message") prompts.set(item.messageId, item);
    // A long turn's work arrives folded into one item of any type.
    if (
      item.runId !== null &&
      (item.deferredWork !== undefined ||
        (WORK_ITEM_TYPES.has(item.type) &&
          // The server's own step on a thread's first message.
          !(item.type === "command_execution" && turnItemIsWorkspacePreparation(item))))
    ) {
      worked.add(item.runId);
    }
  }
  const messageTexts = new Map(projection.messages.map((message) => [message.id, message.text]));
  const reported = reportedModels(projection);

  const turns: TaskTurn[] = [];
  for (const run of projection.runs.toSorted((a, b) => a.ordinal - b.ordinal)) {
    if (run.status === "rolled_back") continue;
    const prompt = prompts.get(run.userMessageId);
    const isAsk = prompt?.createdBy === "user";
    const previous = turns.at(-1);
    const subagents = projection.subagents.filter((subagent) => subagent.runId === run.id);
    const models = new Map<string, TaskModel>();
    const credit = (model: TaskModel) => {
      const key = modelKey(model);
      if (!models.has(key)) models.set(key, model);
    };
    credit({
      instanceId: run.providerInstanceId,
      model: reported.get(run.id) ?? null,
      selection: run.modelSelection,
    });
    for (const subagent of subagents) {
      const instanceId: ProviderInstanceId =
        subagent.modelSelection?.instanceId ?? subagent.providerInstanceId;
      credit({
        instanceId,
        driver: subagent.driver,
        model: subagent.executedModel ?? subagent.model,
        ...(subagent.modelSelection === undefined ? {} : { selection: subagent.modelSelection }),
      });
    }
    turns.push({
      id: run.id,
      text: isAsk
        ? userText(prompt.textOmitted ? (messageTexts.get(prompt.messageId) ?? "") : prompt.text)
        : (previous?.text ?? ""),
      hasLog: isAsk
        ? prompt.context?.records.some((record) => record.kind === TASK_LOG_CONTEXT_KIND) === true
        : previous?.hasLog === true,
      phase: phaseOf(run.status),
      worked: worked.has(run.id) || subagents.length > 0,
      hasSubagents: subagents.length > 0,
      models: [...models.values()],
      startedAt: run.startedAt === null ? null : DateTime.formatIso(run.startedAt),
      completedAt: run.completedAt === null ? null : DateTime.formatIso(run.completedAt),
    });
  }
  return turns;
}

/** A turn's last reply, which is where the agent says what it did. */
export function finalReply(projection: ThreadStructure, run: RunId): string {
  return (
    projection.messages.findLast(
      (message) =>
        message.role === "assistant" && message.runId === run && message.text.trim() !== "",
    )?.text ?? ""
  );
}

const CHECK =
  /\b(?:tests?|suite|checks?|lint(?:er|ing)?|type-?check\w*|builds?|built|compil\w+)\b/iu;
const PASSED =
  /\b(?:pass(?:e[ds]|ing)?|green|clean(?:ly)?|succe(?:ed\w*|ss\w*)|(?:no|without|zero|0) (?:\w+ )?(?:errors|failures))\b/iu;

/**
 * Whether a reply says a test, check or build passed. Only that can be compared with the record;
 * what an agent tried by hand is not in it.
 */
export function claimsPassingCheck(reply: string): boolean {
  return reply.split(/\n|[.!?]\s/u).some((line) => CHECK.test(line) && PASSED.test(line));
}

/** Adds what the finished turns reported. Returns the same log when there is nothing new. */
export function catchUpTaskLog(log: TaskLog, projection: ThreadStructure): TaskLog {
  const applied = new Set(log.applied);
  let next = log;
  let last: RunId | null = null;
  for (const turn of deriveTaskTurns(projection)) {
    if (turn.phase === "live" || applied.has(turn.id)) continue;
    const update = parseTaskLogUpdate(finalReply(projection, turn.id));
    if (update !== null) {
      next = applyTaskLogUpdate(next, turn, update);
      last = turn.id;
    } else if (turn.phase === "stopped" && turn.hasLog && turn.worked) {
      next = addCutOffTurn(next, turn, taskLogTitle(turn.text) || UNTITLED);
    }
  }
  // Each check costs a whole agent session, so only the newest turn gets one.
  const finishedTask = next.tasks.some((task) => task.run === last && task.state === "done");
  return last !== null &&
    finishedTask &&
    claimsPassingCheck(withoutTaskLogUpdate(finalReply(projection, last)))
    ? { ...next, toCheck: last }
    : next;
}
