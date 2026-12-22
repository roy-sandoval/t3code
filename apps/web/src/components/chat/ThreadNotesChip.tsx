import { useGT } from "gt-react";
import { NotebookPenIcon } from "lucide-react";

import { ContextChipPopover, UnresolvedChip } from "../contextChipParts";

/** Marks the message that gave the agent the thread's purpose and key notes. */
export function ThreadNotesChip(props: {
  readonly label: string;
  readonly notes: { readonly purpose: string; readonly keyNotes: string } | null;
}) {
  const gt = useGT();
  if (props.notes === null) {
    return (
      <UnresolvedChip label={props.label} tooltip={gt`This context is no longer available.`} />
    );
  }
  const { purpose, keyNotes } = props.notes;
  return (
    <ContextChipPopover
      kind="mention"
      icon={<NotebookPenIcon />}
      label={props.label}
      accessibleLabel={props.label}
    >
      <div className="flex max-h-64 flex-col gap-2 overflow-y-auto text-xs wrap-anywhere whitespace-pre-wrap">
        {purpose ? <p>{purpose}</p> : null}
        {keyNotes ? <p>{keyNotes}</p> : null}
        {!purpose && !keyNotes ? (
          <p className="text-muted-foreground">{gt`Purpose and key notes were cleared.`}</p>
        ) : null}
      </div>
    </ContextChipPopover>
  );
}
