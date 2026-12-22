import type {
  ComposerContextId,
  OrchestrationMessageContext,
  ThreadId,
  UnknownContextRecord,
} from "@t3tools/contracts";
import {
  formatComposerContextReference,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";

import {
  readLocalStorageValue,
  removeLocalStorageItem,
  useLocalStorage,
  writeLocalStorageValue,
} from "./hooks/useLocalStorage";

/**
 * Fork feature: a purpose and key notes per thread. They live in this device's local storage,
 * because the server has no field for them, and reach the agent as a context record on the next
 * message. Servers pass on records of kinds they do not know, so this needs no server change.
 */
export const THREAD_NOTES_CONTEXT_KIND = "thread-notes";
const THREAD_NOTES_LABEL = "Purpose and key notes";

const ThreadNotes = Schema.Struct({
  purpose: Schema.String,
  /** What the agent reads: Markdown, with `- ` bullets. */
  keyNotes: Schema.String,
  /** What the editor reopens. */
  keyNotesHtml: Schema.String,
  /** The version the agent last received; see `threadNotesVersion`. */
  sent: Schema.NullOr(Schema.String),
});
type ThreadNotes = typeof ThreadNotes.Type;

const EMPTY: ThreadNotes = { purpose: "", keyNotes: "", keyNotesHtml: "", sent: null };

// Thread ids are unique across environments, and a draft keeps its id when it becomes a thread
// or moves to another machine.
const storageKey = (threadId: ThreadId) => `t3code:thread-notes:v1:${threadId}`;

export function useThreadNotes(threadId: ThreadId): ThreadNotes {
  return useLocalStorage(storageKey(threadId), EMPTY, ThreadNotes)[0];
}

export function readThreadNotes(threadId: ThreadId): ThreadNotes {
  return readLocalStorageValue(storageKey(threadId), EMPTY, ThreadNotes);
}

export function updateThreadNotes(threadId: ThreadId, patch: Partial<ThreadNotes>): void {
  writeLocalStorageValue(
    storageKey(threadId),
    (notes: ThreadNotes) => ({ ...notes, ...patch }),
    EMPTY,
    ThreadNotes,
    { keepRejected: true },
  );
}

/** Gives a thread started from this one, or a draft retried under a new id, the same notes. */
export function copyThreadNotes(from: ThreadId, to: ThreadId, sent: string | null): void {
  const notes = readThreadNotes(from);
  if (from === to || (!notes.purpose && !notes.keyNotes)) return;
  updateThreadNotes(to, { ...notes, sent });
}

export function removeThreadNotes(threadId: ThreadId): void {
  try {
    removeLocalStorageItem(storageKey(threadId));
  } catch (error) {
    console.error("Could not remove thread notes.", error);
  }
}

export interface OutgoingThreadNotes {
  readonly version: string;
  readonly record: UnknownContextRecord;
}

/**
 * The record a message should carry, or null when the agent already has the current notes.
 * A compaction or a fresh session can drop them from its context, so both send them again.
 */
export function outgoingThreadNotes(input: {
  readonly threadId: ThreadId;
  readonly messageText: string;
  readonly compactionId: string | null;
  readonly contextResets: boolean;
}): OutgoingThreadNotes | null {
  // Providers match slash commands against the whole message, so the notes wait for the next one.
  if (input.messageText.trimStart().startsWith("/")) return null;
  const notes = readThreadNotes(input.threadId);
  const purpose = notes.purpose.trim();
  const keyNotes = notes.keyNotes.trim();
  const empty = purpose === "" && keyNotes === "";
  if (empty && notes.sent === null) return null;
  const version = JSON.stringify([input.compactionId, purpose, keyNotes]);
  if (version === notes.sent && !input.contextResets) return null;
  // Cleared notes need saying once, not again after every compaction.
  if (empty && notes.sent !== null && isClearedVersion(notes.sent)) return null;
  return {
    version,
    record: {
      version: 1,
      kind: THREAD_NOTES_CONTEXT_KIND,
      contextId: toKindScopedComposerContextId(THREAD_NOTES_CONTEXT_KIND, input.threadId),
      label: THREAD_NOTES_LABEL,
      payload: {
        about: empty
          ? "The user cleared this thread's purpose and key notes. Disregard earlier versions."
          : "The user's purpose and key notes for this whole thread. They replace any earlier version. Keep them in mind; the message itself says what to do now.",
        purpose,
        keyNotes,
      },
    },
  };
}

function isClearedVersion(version: string): boolean {
  return version.endsWith(',"",""]');
}

/** The server forwards only records the text refers to, so the reference has to be in it. */
export function withThreadNotesReference(text: string, notes: OutgoingThreadNotes | null): string {
  if (notes === null) return text;
  const reference = formatComposerContextReference(notes.record);
  return text === "" ? reference : `${text}\n\n${reference}`;
}

export function withThreadNotesRecord(
  context: OrchestrationMessageContext | undefined,
  notes: OutgoingThreadNotes | null,
): OrchestrationMessageContext | undefined {
  if (notes === null) return context;
  return { version: 1, ...context, records: [...(context?.records ?? []), notes.record] };
}

const ThreadNotesPayload = Schema.Struct({ purpose: Schema.String, keyNotes: Schema.String });
const isThreadNotesPayload = Schema.is(ThreadNotesPayload);

export function threadNotesFromContext(
  context: OrchestrationMessageContext | undefined,
  contextId: ComposerContextId | string,
): typeof ThreadNotesPayload.Type | null {
  const record = context?.records.find((candidate) => candidate.contextId === contextId);
  return record && "payload" in record && isThreadNotesPayload(record.payload)
    ? record.payload
    : null;
}
