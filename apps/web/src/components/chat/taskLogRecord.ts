import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import { turnItemIsWorkspacePreparation } from "@t3tools/client-runtime/state/turn-item-presentation";
import type { TurnItemId } from "@t3tools/contracts";
import { commandIndicatesFailure } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";

import type { TaskTurn } from "./threadTaskLog";

/** Characters of commands and output, about 3,000 tokens. */
const MAX_SIZE = 12_000;
const MAX_FILES = 15;
const MAX_CHECKS = 12;
const MAX_COMMAND = 200;
const MAX_LINE = 160;
const MAX_LINES = 12;
const MAX_STEPS = 8;

const CHECK =
  /\b(?:tests?|vitest|jest|pytest|playwright|checks?|lint|eslint|oxlint|tsc|tsgo|typecheck|build|compile|verify)\b/iu;
const RESULT =
  /\b(?:built|pass(?:ed|es)?|fail(?:ed|ures?|s)?|errors?|exit(?:ed)?|success(?:ful)?|ok)\b/iu;
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/gu;
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[\s\S]*?\n\2(?=\s|$)/gu;

export interface RecordedCommand {
  readonly id: TurnItemId;
  /** What `getTurnItem` names this version of the item. */
  readonly revision: string;
  readonly text: string;
  readonly result: "failed" | "finished" | "unfinished";
  readonly exitCode: number | undefined;
  /** Whether it looks like a test or build, whose result shows only in its output. */
  readonly isCheck: boolean;
}

/** What T3 Code itself recorded during a turn, whatever the agent said about it. */
export interface TaskRecord {
  readonly commands: ReadonlyArray<RecordedCommand>;
  readonly files: ReadonlyArray<string>;
  /** Steps the server folded away, so their absence here says nothing. */
  readonly unloaded: number;
  readonly hasSubagents: boolean;
}

const oneLine = (text: string, limit: number) => {
  const line = text.replace(/\s+/gu, " ").trim();
  if (line.length <= limit) return line;
  const half = Math.floor(limit / 2);
  return `${line.slice(0, half)} […] ${line.slice(-half)}`;
};

/** A check's own steps, so a build in the middle of a long line of commands is not cut out. */
function checkSteps(input: string): string {
  const steps = input
    .split(/&&|\|\||[;&\n]/u)
    .map((step) => step.trim())
    .filter((step) => CHECK.test(step));
  return steps
    .slice(-MAX_STEPS)
    .map((step) => oneLine(step, MAX_LINE))
    .join("; ");
}

export function taskRecord(projection: ThreadStructure, turn: TaskTurn): TaskRecord {
  const commands: RecordedCommand[] = [];
  const files = new Set<string>();
  let unloaded = 0;
  for (const item of projection.turnItems) {
    if (item.runId !== turn.id) continue;
    unloaded += item.deferredWork?.itemCount ?? 0;
    if (item.type === "file_change" && item.status === "completed") {
      for (const name of item.changes?.map((change) => change.path) ?? [item.fileName]) {
        files.add(name);
      }
    }
    if (item.type !== "command_execution" || turnItemIsWorkspacePreparation(item)) continue;
    // A script passed inline can name anything, and says little about what the command checks.
    const input = item.input.replace(HEREDOC, "<<…");
    const isCheck = CHECK.test(input);
    commands.push({
      id: item.id,
      revision: DateTime.formatIso(item.updatedAt),
      text: isCheck ? checkSteps(input) : oneLine(input, MAX_COMMAND),
      result:
        item.status === "failed" || commandIndicatesFailure(item)
          ? "failed"
          : item.status === "completed"
            ? "finished"
            : "unfinished",
      exitCode: item.exitCode,
      isCheck,
    });
  }
  return {
    commands,
    files: [...files],
    unloaded,
    hasSubagents: turn.hasSubagents,
  };
}

/** Whether a run missing from the record was not made, rather than just not listed. */
export const isCompleteRecord = (record: TaskRecord) =>
  record.unloaded === 0 && !record.hasSubagents;

/** The commands whose output the record needs. The last ones, since those show how it ended. */
export function checksToRead(record: TaskRecord): ReadonlyArray<RecordedCommand> {
  return record.commands.filter((command) => command.isCheck).slice(-MAX_CHECKS);
}

/** The lines that show a result, and the last few, which is where most tools print theirs. */
export function outputResult(output: string): ReadonlyArray<string> {
  const lines = output
    .replace(ANSI, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("Shell cwd was reset"));
  return lines
    .filter((line, index) => index >= lines.length - 3 || RESULT.test(line))
    .slice(-MAX_LINES)
    .map((line) => oneLine(line, MAX_LINE));
}

/** The record as the checking model reads it. `outputs` holds what could be fetched, by command. */
export function describeTaskRecord(
  record: TaskRecord,
  outputs: ReadonlyMap<TurnItemId, string>,
): string {
  const read = new Set(checksToRead(record).map((command) => command.id));
  const commands: string[] = [];
  let size = 0;
  // Newest first, since the last runs decide whether a claim holds.
  for (const command of record.commands.toReversed()) {
    const code = command.exitCode === undefined ? "" : `, exit code ${command.exitCode}`;
    const output = read.has(command.id) ? outputs.get(command.id) : undefined;
    const text = [
      `- [${command.result}${code}] ${command.text}`,
      ...(output === undefined
        ? command.isCheck
          ? ["    output not available"]
          : []
        : outputResult(output).map((line) => `    > ${line}`)),
    ].join("\n");
    size += text.length;
    if (size > MAX_SIZE) break;
    commands.unshift(text);
  }

  const notes: string[] = [];
  const earlier = record.commands.length - commands.length;
  if (record.unloaded > 0) notes.push(`INCOMPLETE: ${record.unloaded} more steps are not listed.`);
  if (earlier > 0) notes.push(`INCOMPLETE: ${earlier} earlier commands are not listed.`);
  if (record.hasSubagents) notes.push("INCOMPLETE: what subagents ran is not listed.");
  if (notes.length === 0) notes.push("COMPLETE: every command is listed.");
  if (record.files.length > 0) {
    const names = record.files
      .slice(0, MAX_FILES)
      .map((name) => name.split("/").slice(-2).join("/"));
    const more = record.files.length - names.length;
    notes.push(`Files edited: ${names.join(", ")}${more > 0 ? `, and ${more} more` : ""}`);
  }
  notes.push(
    commands.length === 0
      ? "No commands were run."
      : "Commands, in order, with the output of tests, checks and builds only:",
    ...commands,
  );
  return notes.join("\n");
}
