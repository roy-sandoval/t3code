import "../../index.css";

import { ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { readThreadNotes, updateThreadNotes } from "../../threadNotes";
import { ThreadKeyNotesSection, ThreadPurposeSection } from "./ThreadDetailsNotes";

const Notes = ({ threadId }: { threadId: ThreadId }) => (
  <div data-testid="card" className="dropdown-glass w-72 overflow-hidden rounded-2xl">
    <ThreadPurposeSection threadId={threadId} />
    <div className="border-border/65 border-t">
      <ThreadKeyNotesSection threadId={threadId} />
    </div>
  </div>
);

it("saves a purpose and bulleted key notes for each thread", async () => {
  const threadA = ThreadId.make("notes-ui-a");
  const threadB = ThreadId.make("notes-ui-b");
  localStorage.clear();
  await using screen = await render(<Notes threadId={threadA} />);

  await page.getByRole("textbox", { name: "Purpose" }).fill("Add a purpose field");
  await page.getByRole("textbox", { name: "Key notes" }).click();
  await userEvent.keyboard("- First note{Enter}Second note{Enter}{Tab}Nested");

  await expect
    .poll(() => readThreadNotes(threadA))
    .toMatchObject({
      purpose: "Add a purpose field",
      keyNotes: "- First note\n- Second note\n  - Nested",
    });

  await screen.rerender(<Notes threadId={threadB} />);
  await expect.element(page.getByRole("textbox", { name: "Purpose" })).toHaveValue("");
  await expect.element(page.getByRole("textbox", { name: "Key notes" })).toHaveTextContent("");

  await screen.rerender(<Notes threadId={threadA} />);
  await expect.element(page.getByText("Nested")).toBeVisible();

  // Another window's edit reaches the open editor.
  await act(async () => updateThreadNotes(threadA, { keyNotesHtml: "<p>Elsewhere</p>" }));
  await expect.element(page.getByText("Elsewhere")).toBeVisible();
});
