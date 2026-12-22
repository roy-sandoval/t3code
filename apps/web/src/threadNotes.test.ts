import { OrchestrationMessageContext, ThreadId } from "@t3tools/contracts";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { keyNotesMarkdown } from "./components/chat/threadKeyNotesMarkdown";
import {
  copyThreadNotes,
  outgoingThreadNotes,
  readThreadNotes,
  updateThreadNotes,
  withThreadNotesRecord,
  withThreadNotesReference,
} from "./threadNotes";

const send = (threadId: ThreadId, overrides: object = {}) =>
  outgoingThreadNotes({
    threadId,
    messageText: "Hello",
    compactionId: null,
    contextResets: false,
    ...overrides,
  });

const decodeContext = Schema.decodeUnknownSync(OrchestrationMessageContext);

describe("thread notes", () => {
  it("reach the agent through the context contract the server decodes", () => {
    const threadId = ThreadId.make("notes-provider");
    updateThreadNotes(threadId, { purpose: "Ship the fork", keyNotes: "- one\n- two" });
    const notes = send(threadId);
    const context = decodeContext(withThreadNotesRecord(undefined, notes));
    const prompt = projectComposerContextForProvider({
      text: withThreadNotesReference("Hello", notes),
      records: context.records,
    });
    expect(prompt).toMatch(/^Hello/);
    expect(prompt).toContain('"purpose":"Ship the fork"');
    expect(prompt).toContain('"keyNotes":"- one\\n- two"');
  });

  it("are sent again only when they change or the agent may have lost them", () => {
    const threadId = ThreadId.make("notes-resend");
    expect(send(threadId)).toBeNull();
    updateThreadNotes(threadId, { purpose: "A" });
    updateThreadNotes(threadId, { sent: send(threadId)!.version });
    expect(send(threadId)).toBeNull();
    expect(send(threadId, { contextResets: true })).not.toBeNull();
    expect(send(threadId, { compactionId: "compaction-1" })).not.toBeNull();
    updateThreadNotes(threadId, { purpose: "B" });
    expect(send(threadId, { messageText: "/compact" })).toBeNull();
    expect(send(threadId)).not.toBeNull();
    updateThreadNotes(threadId, { purpose: "" });
    const cleared = send(threadId)!;
    expect(JSON.stringify(cleared.record.payload)).toContain("cleared");
    updateThreadNotes(threadId, { sent: cleared.version });
    expect(send(threadId, { compactionId: "compaction-2" })).toBeNull();
  });

  it("follow a draft to its new thread", () => {
    const [from, to] = [ThreadId.make("notes-from"), ThreadId.make("notes-to")];
    updateThreadNotes(from, { purpose: "Keep me" });
    copyThreadNotes(from, to, null);
    expect(readThreadNotes(to)).toMatchObject({ purpose: "Keep me", sent: null });
  });

  it("write nested lists as Markdown", () => {
    const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
    expect(
      keyNotesMarkdown({
        type: "doc",
        content: [
          p("Intro"),
          {
            type: "bulletList",
            content: [
              {
                type: "listItem",
                content: [
                  p("a"),
                  { type: "bulletList", content: [{ type: "listItem", content: [p("b")] }] },
                ],
              },
            ],
          },
        ],
      }),
    ).toBe("Intro\n- a\n  - b");
  });
});
