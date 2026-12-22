import {
  ModelSelection,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import {
  readLocalStorageValue,
  removeLocalStorageItem,
  useLocalStorage,
  writeLocalStorageValue,
} from "./hooks/useLocalStorage";
import type { TaskLogUpdate } from "./taskLogUpdate";

/**
 * Fork feature: each thread's tasks, kept by the agent in the thread and edited by the user. The
 * server has no field for them, so they live in this device's local storage.
 */
export const TaskState = Schema.Literals(["in-progress", "backlog", "done"]);
export type TaskState = typeof TaskState.Type;

/** A model that worked on a task, as much as the server said of it. */
const TaskModel = Schema.Struct({
  instanceId: ProviderInstanceId,
  driver: Schema.optionalKey(ProviderDriverKind),
  model: Schema.NullOr(Schema.String),
  selection: Schema.optionalKey(ModelSelection),
});
export type TaskModel = typeof TaskModel.Type;

const Task = Schema.Struct({
  /** What the agent calls it, so never given to another task. */
  id: Schema.Number,
  title: Schema.String,
  state: TaskState,
  steps: Schema.Array(Schema.String),
  /** When it last changed, unless that was only learned of afterwards. */
  at: Schema.optionalKey(Schema.String),
  /** What is still open. */
  left: Schema.optionalKey(Schema.String),
  models: Schema.Array(TaskModel),
  /** The turn that last changed it, or null for the user. */
  run: Schema.NullOr(RunId),
  /** A turn that ended before the agent could say what it did, titled in the user's words. */
  isCutOff: Schema.optionalKey(Schema.Boolean),
  /** Where the agent's account and T3 Code's own record of that turn differ. */
  doubt: Schema.optionalKey(
    Schema.Struct({ kind: Schema.Literals(["conflict", "unconfirmed"]), text: Schema.String }),
  ),
});
export type Task = typeof Task.Type;

const TaskLog = Schema.Struct({
  /** Newest change first. */
  tasks: Schema.Array(Task),
  nextId: Schema.Number,
  /** Turns whose update is in here, so a reply is never counted twice. */
  applied: Schema.Array(RunId),
  /** The agent and context that hold the full instructions. */
  taught: Schema.NullOr(Schema.String),
  /** The log as the agent last received it. */
  sent: Schema.NullOr(Schema.String),
  /** A turn still to compare with T3 Code's record. */
  toCheck: Schema.NullOr(RunId),
});
export type TaskLog = typeof TaskLog.Type;

export const EMPTY_TASK_LOG: TaskLog = {
  tasks: [],
  nextId: 1,
  applied: [],
  taught: null,
  sent: null,
  toCheck: null,
};

const MAX_STEPS = 20;
const storageKey = (threadId: ThreadId) => `t3code:tasks:v1:${threadId}`;

export function useTaskLog(threadId: ThreadId): TaskLog {
  return useLocalStorage(storageKey(threadId), EMPTY_TASK_LOG, TaskLog)[0];
}

export function readTaskLog(threadId: ThreadId): TaskLog {
  return readLocalStorageValue(storageKey(threadId), EMPTY_TASK_LOG, TaskLog);
}

export function changeTaskLog(threadId: ThreadId, change: (log: TaskLog) => TaskLog): void {
  writeLocalStorageValue(storageKey(threadId), change, EMPTY_TASK_LOG, TaskLog, {
    keepRejected: true,
  });
}

export function removeTaskLog(threadId: ThreadId): void {
  try {
    removeLocalStorageItem(storageKey(threadId));
  } catch (error) {
    console.error("Could not remove the task log.", error);
  }
}

/** Whether the log is folded to its heading, in every thread on this device. */
export function useTaskLogCollapsed() {
  return useLocalStorage("t3code:task-log-collapsed:v1", false, Schema.Boolean);
}

const sameTitle = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The turn a change came from. */
export interface TaskLogTurn {
  readonly id: RunId;
  readonly models: ReadonlyArray<TaskModel>;
  readonly completedAt: string | null;
}

/** Adds what a turn reported. A task the user removed stays removed. */
export function applyTaskLogUpdate(
  log: TaskLog,
  turn: TaskLogTurn,
  update: TaskLogUpdate,
): TaskLog {
  const { id: run, models } = turn;
  if (log.applied.includes(run)) return log;
  let { tasks, nextId } = log;
  for (const change of update) {
    const existing = tasks.find((task) =>
      change.id === null ? sameTitle(task.title, change.title ?? "") : task.id === change.id,
    );
    if (existing === undefined && (change.id !== null || change.title === null)) continue;
    if (change.state === "remove") {
      // Only a cut-off turn is the agent's to take out, once its work is under another task.
      if (existing?.isCutOff) tasks = tasks.filter((task) => task !== existing);
      continue;
    }
    const before: Pick<Task, "id" | "title" | "steps" | "models" | "at"> = existing ?? {
      id: nextId++,
      title: "",
      steps: [],
      models: [],
    };
    // Work from earlier turns may have been another model's.
    const credited = change.isEarlier ? [] : models;
    // Nor was it done when this turn ended.
    const at = change.isEarlier ? before.at : turn.completedAt;
    const known = new Set(before.models.map(modelKey));
    const task: Task = {
      id: before.id,
      title: change.title ?? before.title,
      state: change.state,
      steps: [
        ...before.steps,
        ...change.steps.filter((step) => !before.steps.includes(step)),
      ].slice(-MAX_STEPS),
      ...(at ? { at } : {}),
      ...(change.left === null ? {} : { left: change.left }),
      models: [...before.models, ...credited.filter((model) => !known.has(modelKey(model)))],
      run,
    };
    tasks = [task, ...tasks.filter((other) => other.id !== task.id)];
  }
  return { ...log, tasks, nextId, applied: [...log.applied, run] };
}

/** Keeps a turn that ended early in sight, until the agent or the user says what became of it. */
export function addCutOffTurn(log: TaskLog, turn: TaskLogTurn, title: string): TaskLog {
  const applied = [...log.applied, turn.id];
  if (log.tasks.some((task) => task.isCutOff && sameTitle(task.title, title))) {
    return { ...log, applied };
  }
  const task: Task = {
    id: log.nextId,
    title,
    state: "in-progress",
    steps: [],
    models: turn.models,
    run: turn.id,
    ...(turn.completedAt === null ? {} : { at: turn.completedAt }),
    isCutOff: true,
  };
  return { ...log, applied, nextId: log.nextId + 1, tasks: [task, ...log.tasks] };
}

export const modelKey = (model: TaskModel) =>
  `${model.instanceId} ${model.model ?? model.selection?.model}`;

export function editTask(
  threadId: ThreadId,
  id: number,
  patch: Partial<Pick<Task, "title" | "state">>,
): void {
  changeTaskLog(threadId, (log) => {
    const task = log.tasks.find((candidate) => candidate.id === id);
    if (task === undefined) return log;
    if (patch.state === undefined) {
      const renamed = { ...task, ...patch };
      return { ...log, tasks: log.tasks.map((other) => (other.id === id ? renamed : other)) };
    }
    // Moving a task is the user's own judgment of it, which settles any doubt.
    const { doubt: _doubt, isCutOff: _isCutOff, ...rest } = task;
    return {
      ...log,
      tasks: [
        { ...rest, ...patch, at: new Date().toISOString() },
        ...log.tasks.filter((other) => other.id !== id),
      ],
    };
  });
}

export function removeTask(threadId: ThreadId, id: number): void {
  changeTaskLog(threadId, (log) => ({
    ...log,
    tasks: log.tasks.filter((task) => task.id !== id),
  }));
}

export function addTask(threadId: ThreadId, title: string, state: TaskState): void {
  changeTaskLog(threadId, (log) => ({
    ...log,
    nextId: log.nextId + 1,
    tasks: [
      {
        id: log.nextId,
        title,
        state,
        steps: [],
        models: [],
        run: null,
        at: new Date().toISOString(),
      },
      ...log.tasks,
    ],
  }));
}

/** Records the outcome of checking a turn. Null when nothing was found, or it could not be done. */
export function settleTaskLogCheck(threadId: ThreadId, run: RunId, doubt: Task["doubt"] | null) {
  changeTaskLog(threadId, (log) =>
    log.toCheck !== run
      ? log
      : {
          ...log,
          toCheck: null,
          tasks: doubt
            ? log.tasks.map((task) =>
                task.run === run && task.state === "done" ? { ...task, doubt } : task,
              )
            : log.tasks,
        },
  );
}

const CHECKER_SUFFIX = "-task-log";

/** The side chat that checks a thread's tasks. A fixed id, so two windows share one. */
export const taskLogCheckerId = (threadId: ThreadId) => `${threadId}${CHECKER_SUFFIX}` as ThreadId;
export const isTaskLogChecker = (threadId: ThreadId) => threadId.endsWith(CHECKER_SUFFIX);
