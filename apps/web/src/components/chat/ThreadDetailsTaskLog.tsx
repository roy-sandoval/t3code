import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveSubagentMetadata } from "@t3tools/client-runtime/state/subagent-display";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleHelpIcon,
  CircleIcon,
  EllipsisIcon,
  PlusIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { textDirection } from "~/textDirection";
import { formatChatTimestampTooltip, formatCompactTimestamp } from "../../timestampFormat";
import { cn } from "../../lib/utils";
import { useClientSettings } from "../../hooks/useSettings";
import { useQuietThreadProjection } from "../../state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import {
  addTask,
  editTask,
  modelKey,
  removeTask,
  useTaskLog,
  useTaskLogCollapsed,
  type Task,
  type TaskLog,
  type TaskModel,
  type TaskState,
} from "../../taskLog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AgentElapsed } from "./AgentElapsed";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { deriveTaskTurns, type TaskTurn } from "./threadTaskLog";
import { taskLogTitle } from "./taskLogTitle";
import { EnvironmentSubagentAvatar } from "./V2LifecycleRow";

const GROUPS = [
  {
    state: "in-progress",
    label: msg("In progress"),
    move: msg("Move to In progress"),
  },
  { state: "backlog", label: msg("Backlog"), move: msg("Move to Backlog") },
  { state: "done", label: msg({ context: "finished tasks" })`Done`, move: msg("Move to Done") },
] as const satisfies ReadonlyArray<{ state: TaskState; label: string | Msg; move: string | Msg }>;

const MAX_TITLE = 80;

/** The thread's tasks, as its agent reports them after each turn and the user edits them. */
export function ThreadTaskLogSection({
  environmentId,
  threadId,
  compact,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly compact: boolean;
}) {
  const projection =
    useQuietThreadProjection(scopeThreadRef(environmentId, threadId))?.projection ?? null;
  const log = useTaskLog(threadId);
  if (projection === null) return null;
  const last = deriveTaskTurns(projection).at(-1);
  const working = last?.phase === "live" ? last : null;
  const isEmpty = log.tasks.length === 0 && working === null;
  if (compact && isEmpty) return null;
  return (
    <TaskLogSection
      key={threadId}
      environmentId={environmentId}
      threadId={threadId}
      log={log}
      working={working}
      compact={compact}
    />
  );
}

function TaskLogSection({
  environmentId,
  threadId,
  log,
  working,
  compact,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly log: TaskLog;
  /** The turn going on now, which the agent has not reported on yet. */
  readonly working: TaskTurn | null;
  readonly compact: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const [collapsed, setCollapsed] = useTaskLogCollapsed();
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const [adding, setAdding] = useState(false);
  const toggle = (id: number) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  // A short card shows only what is going on now, or else the latest task.
  const shown = compact ? (working === null ? log.tasks.slice(0, 1) : []) : log.tasks;
  return (
    <ThreadDetailsSection
      headingId="thread-details-task-log-heading"
      title={gt`Task log`}
      // A short card drops the heading, but a collapsed log is only its heading.
      showHeading={!compact || collapsed}
      actions={
        <>
          {collapsed || compact ? null : (
            <Button
              variant="ghost-muted"
              size="icon-micro"
              aria-label={gt`Add to backlog`}
              title={gt`Add to backlog`}
              onClick={() => setAdding(true)}
            >
              <PlusIcon aria-hidden />
            </Button>
          )}
          <Button
            variant="ghost-muted"
            size="icon-micro"
            aria-expanded={!collapsed}
            aria-label={collapsed ? gt`Expand task log` : gt`Collapse task log`}
            onClick={() => setCollapsed(!collapsed)}
          >
            <ChevronDownIcon
              aria-hidden
              className={cn("transition-transform", collapsed && "-rotate-90")}
            />
          </Button>
        </>
      }
    >
      {collapsed ? null : (
        <div
          data-thread-details-task-list
          className="flex max-h-80 flex-col gap-1.5 overflow-y-auto text-xs"
        >
          {GROUPS.map(({ state, label }) => {
            const tasks = shown.filter((task) => task.state === state);
            const isCurrent = state === "in-progress";
            const isAdding = state === "backlog" && adding && !compact;
            const live = isCurrent ? working : null;
            const count = tasks.length + (live === null ? 0 : 1);
            if (count === 0 && !isAdding) return null;
            return (
              <div key={state} role="group" aria-label={m(label)}>
                {compact ? null : (
                  <h4 className="px-2.5 py-1 text-2xs text-muted-foreground/70 select-none">
                    {m(label)} <span className="tabular-nums">{count}</span>
                  </h4>
                )}
                <ul>
                  {live === null ? null : <WorkingRow environmentId={environmentId} turn={live} />}
                  {isAdding ? (
                    <li className="px-2 py-1">
                      <TitleInput
                        label={gt`New backlog task`}
                        initial=""
                        onDone={(title) => {
                          setAdding(false);
                          if (title !== null) addTask(threadId, title, "backlog");
                        }}
                      />
                    </li>
                  ) : null}
                  {tasks.map((task) => (
                    <TaskRow
                      key={task.id}
                      environmentId={environmentId}
                      threadId={threadId}
                      task={task}
                      open={!compact && open.has(task.id)}
                      onToggle={compact ? undefined : () => toggle(task.id)}
                    />
                  ))}
                </ul>
              </div>
            );
          })}
          {log.tasks.length === 0 && working === null && !adding ? (
            <p className="px-2.5 pb-1 text-muted-foreground/60">
              {gt`The agent adds tasks here as it finishes them.`}
            </p>
          ) : null}
        </div>
      )}
    </ThreadDetailsSection>
  );
}

function RowBody({
  icon,
  title,
  children,
}: {
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <>
      <span className="flex h-6 shrink-0 items-center">{icon}</span>
      <span className="min-w-0 flex-1 py-1">
        {title}
        {children ? (
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-2xs text-muted-foreground">
            {children}
          </span>
        ) : null}
      </span>
    </>
  );
}

function RowTitle({ text, children }: { readonly text: string; readonly children?: ReactNode }) {
  return (
    <span className="line-clamp-2 text-foreground/90 wrap-anywhere" dir={textDirection(text)}>
      {children}
      {text}
    </span>
  );
}

function TaskTime({ at }: { readonly at: string }) {
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <time
            dateTime={at}
            className="absolute end-2 bottom-1 text-2xs text-muted-foreground/70 tabular-nums"
          />
        }
      >
        {formatCompactTimestamp(at, timestampFormat)}
      </TooltipTrigger>
      <TooltipPopup>{formatChatTimestampTooltip(at, timestampFormat, m)}</TooltipPopup>
    </Tooltip>
  );
}

/** The same marks as the agent's own steps, with a dashed ring for work not started. */
function StateIcon({ state }: { readonly state: TaskState }) {
  const className = "mx-0.5 size-3.5";
  switch (state) {
    case "in-progress":
      return <CircleDotIcon aria-hidden className={cn(className, "text-primary")} />;
    case "backlog":
      return <CircleDashedIcon aria-hidden className={cn(className, "text-muted-foreground/60")} />;
    case "done":
      return <CheckIcon aria-hidden className={cn(className, "text-success")} />;
  }
}

function ModelName({
  environmentId,
  model,
}: {
  readonly environmentId: EnvironmentId;
  readonly model: TaskModel;
}) {
  const m = useMessages();
  const provider = useEnvironmentProvidersIgnoringCheckedAt()
    .get(environmentId)
    ?.find((candidate) => candidate.instanceId === model.instanceId);
  return (
    <span className="flex items-center gap-1">
      {/* Beside small text, so smaller than the avatar's own size. */}
      <span className="flex [&_img]:size-3 [&_svg]:size-3 [&>span]:h-4 [&>span]:w-3">
        <EnvironmentSubagentAvatar
          environmentId={environmentId}
          providerInstanceId={model.instanceId}
          driver={model.driver}
          plain
        />
      </span>
      {
        resolveSubagentMetadata(
          { model: model.model, modelSelection: model.selection, provider },
          m,
        ).modelLabel
      }
    </span>
  );
}

function WorkingRow({
  environmentId,
  turn,
}: {
  readonly environmentId: EnvironmentId;
  readonly turn: TaskTurn;
}) {
  const gt = useGT();
  return (
    <li className="flex min-w-0 items-start gap-2 px-2">
      <RowBody
        icon={<StateIcon state="in-progress" />}
        title={<RowTitle text={taskLogTitle(turn.text) || gt`Attachment`} />}
      >
        {turn.models.map((model) => (
          <ModelName key={modelKey(model)} environmentId={environmentId} model={model} />
        ))}
        <span className="text-primary">{gt`Working`}</span>
        <AgentElapsed
          agent={{ status: "running", startedAt: turn.startedAt, completedAt: null }}
          compact
        />
      </RowBody>
    </li>
  );
}

function TaskRow({
  environmentId,
  threadId,
  task,
  open,
  onToggle,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly task: Task;
  readonly open: boolean;
  readonly onToggle: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const [renaming, setRenaming] = useState(false);
  const hasDetails = task.steps.length > 0 || task.left !== undefined || task.doubt !== undefined;
  const body = (
    <RowBody
      icon={<StateIcon state={task.state} />}
      title={
        <RowTitle text={task.title}>
          {task.doubt?.kind === "conflict" ? (
            <TriangleAlertIcon
              role="img"
              aria-label={gt`Does not match the record`}
              className="me-1 inline size-3 -translate-y-px text-warning"
            />
          ) : null}
        </RowTitle>
      }
    >
      {task.models.map((model) => (
        <ModelName key={modelKey(model)} environmentId={environmentId} model={model} />
      ))}
      {task.isCutOff ? <span className="text-warning">{gt`Stopped early`}</span> : null}
      {/* Keeps a line for the time, which sits in the row's corner. */}
      {task.at !== undefined && task.models.length === 0 ? <span className="h-4" /> : null}
    </RowBody>
  );
  if (renaming) {
    return (
      <li className="px-2 py-1">
        <TitleInput
          label={gt`Task name`}
          initial={task.title}
          onDone={(title) => {
            setRenaming(false);
            if (title !== null) editTask(threadId, task.id, { title });
          }}
        />
      </li>
    );
  }
  return (
    <li>
      <div className="group/task relative flex min-w-0 items-start rounded-md hover:bg-accent/60">
        {onToggle && hasDetails ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={onToggle}
            className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 rounded-md px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset"
          >
            {body}
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "mt-1.5 size-3 shrink-0 text-muted-foreground transition-transform",
                !open && "-rotate-90",
              )}
            />
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-start gap-2 px-2">{body}</div>
        )}
        {onToggle ? (
          <span className="flex shrink-0 opacity-0 group-focus-within/task:opacity-100 group-hover/task:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100">
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-micro"
                    className="mt-0.5 me-1"
                    aria-label={gt`Edit ${{ task: task.title }}`}
                  />
                }
              >
                <EllipsisIcon aria-hidden />
              </MenuTrigger>
              <MenuPopup align="end">
                {GROUPS.filter(({ state }) => state !== task.state).map(({ state, move }) => (
                  <MenuItem key={state} onClick={() => editTask(threadId, task.id, { state })}>
                    {m(move)}
                  </MenuItem>
                ))}
                <MenuSeparator />
                <MenuItem onClick={() => setRenaming(true)}>{gt`Rename`}</MenuItem>
                <MenuItem variant="destructive" onClick={() => removeTask(threadId, task.id)}>
                  {gt`Delete`}
                </MenuItem>
              </MenuPopup>
            </Menu>
          </span>
        ) : null}
        {task.at === undefined ? null : <TaskTime at={task.at} />}
      </div>
      {open && hasDetails ? (
        <ul className="ps-7 pb-1.5">
          {task.steps.map((step) => (
            <DetailLine
              key={step}
              icon={<span className="mx-1 size-1 rounded-full bg-muted-foreground/60" />}
              text={step}
            />
          ))}
          {task.left === undefined ? null : (
            <DetailLine
              icon={<CircleIcon className="size-3" />}
              text={gt`Still open: ${{ left: task.left }}`}
            />
          )}
          {task.doubt === undefined ? null : task.doubt.kind === "conflict" ? (
            <DetailLine
              className="text-warning"
              icon={<TriangleAlertIcon className="size-3" />}
              text={task.doubt.text}
            />
          ) : (
            <DetailLine
              icon={<CircleHelpIcon className="size-3" />}
              text={gt`Not confirmed: ${{ claim: task.doubt.text }}`}
            />
          )}
        </ul>
      ) : null}
    </li>
  );
}

function DetailLine({
  icon,
  text,
  className,
}: {
  readonly icon: ReactNode;
  readonly text: string;
  readonly className?: string;
}) {
  return (
    <li
      className={cn(
        "flex min-w-0 items-start gap-1.5 px-2 py-0.5 text-muted-foreground",
        className,
      )}
    >
      <span aria-hidden className="flex h-4 w-3 shrink-0 items-center justify-center">
        {icon}
      </span>
      <span className="min-w-0 wrap-anywhere" dir={textDirection(text)}>
        {text}
      </span>
    </li>
  );
}

/** Enter or leaving the field keeps the text; Escape gives it up. */
function TitleInput({
  label,
  initial,
  onDone,
}: {
  readonly label: string;
  readonly initial: string;
  /** Null when there is nothing to save. */
  readonly onDone: (title: string | null) => void;
}) {
  const [title, setTitle] = useState(initial);
  const save = () => {
    const next = title.trim();
    onDone(next === "" || next === initial ? null : next);
  };
  return (
    <Input
      size="sm"
      autoFocus
      value={title}
      maxLength={MAX_TITLE}
      aria-label={label}
      placeholder={label}
      onChange={(event) => setTitle(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") save();
        else if (event.key === "Escape") {
          event.stopPropagation();
          onDone(null);
        }
      }}
    />
  );
}
