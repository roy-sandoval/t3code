import type { ThreadId } from "@t3tools/contracts";
import type { JSONContent } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { useGT } from "gt-react";
import { ListIcon } from "lucide-react";
import { useEffect } from "react";

import { readThreadNotes, updateThreadNotes, useThreadNotes } from "../../threadNotes";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { keyNotesMarkdown } from "./threadKeyNotesMarkdown";

const PURPOSE_MAX_LENGTH = 4_000;

export function ThreadPurposeSection({ threadId }: { readonly threadId: ThreadId }) {
  const gt = useGT();
  const { purpose } = useThreadNotes(threadId);
  return (
    <ThreadDetailsSection headingId="thread-details-purpose-heading" title={gt`Purpose`}>
      <div data-thread-details-notes className="px-0.5">
        <Textarea
          size="sm"
          rows={2}
          value={purpose}
          maxLength={PURPOSE_MAX_LENGTH}
          aria-labelledby="thread-details-purpose-heading"
          placeholder={gt`What is this thread for?`}
          className="[&_textarea]:max-h-40 [&_textarea]:resize-none"
          onChange={(event) => updateThreadNotes(threadId, { purpose: event.target.value })}
        />
      </div>
    </ThreadDetailsSection>
  );
}

const KEY_NOTES_EXTENSIONS = [
  StarterKit.configure({
    blockquote: false,
    code: false,
    codeBlock: false,
    heading: false,
    horizontalRule: false,
    link: false,
    strike: false,
    trailingNode: false,
    underline: false,
  }),
];

/** Keyed by thread, so each thread gets its own editor and undo history. */
export function ThreadKeyNotesSection({ threadId }: { readonly threadId: ThreadId }) {
  return <KeyNotesEditor key={threadId} threadId={threadId} />;
}

function KeyNotesEditor({ threadId }: { readonly threadId: ThreadId }) {
  const gt = useGT();
  const { keyNotesHtml } = useThreadNotes(threadId);
  const editor = useEditor({
    extensions: KEY_NOTES_EXTENSIONS,
    content: readThreadNotes(threadId).keyNotesHtml,
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-labelledby": "thread-details-key-notes-heading",
        class:
          "min-h-16 max-h-60 overflow-y-auto px-2.5 py-1 outline-none wrap-anywhere [&_li>ul]:my-0 [&_ol]:list-decimal [&_ol]:ps-5 [&_ul]:list-disc [&_ul]:ps-4 [&_li::marker]:text-muted-foreground",
      },
    },
    onUpdate: ({ editor: current }) =>
      updateThreadNotes(threadId, {
        keyNotes: keyNotesMarkdown(current.getJSON() as JSONContent),
        keyNotesHtml: current.isEmpty ? "" : current.getHTML(),
      }),
  });
  const { isEmpty, inBulletList } = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      isEmpty: current.isEmpty && !current.isActive("bulletList"),
      inBulletList: current.isActive("bulletList"),
    }),
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- another window can edit the same thread's notes, and the editor owns its document
  useEffect(() => {
    const shown = editor.isEmpty ? "" : editor.getHTML();
    if (shown !== keyNotesHtml) editor.commands.setContent(keyNotesHtml, { emitUpdate: false });
  }, [editor, keyNotesHtml]);

  return (
    <ThreadDetailsSection
      headingId="thread-details-key-notes-heading"
      title={gt`Key notes`}
      actions={
        <Button
          variant="ghost-muted"
          size="icon-micro"
          aria-label={gt`Bulleted list`}
          aria-pressed={inBulletList}
          data-pressed={inBulletList || undefined}
          // Keeps the selection in the editor, so the list starts where the cursor is.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
        >
          <ListIcon aria-hidden />
        </Button>
      }
    >
      <div data-thread-details-notes className="px-0.5">
        <div
          // The look of `Textarea`, which cannot hold a rich text editor.
          className="relative rounded-lg border border-input bg-background text-base text-foreground shadow-xs/5 transition-shadow not-dark:bg-clip-padding focus-within:border-ring focus-within:shadow-none focus-within:ring-3 focus-within:ring-ring/24 focus-within:ring-inset sm:text-sm dark:bg-input/32"
        >
          {isEmpty ? (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-x-2.5 top-1 text-placeholder"
            >
              {gt`Type - and a space for bullets`}
            </span>
          ) : null}
          <EditorContent editor={editor} />
        </div>
      </div>
    </ThreadDetailsSection>
  );
}
