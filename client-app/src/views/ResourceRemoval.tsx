import type { ReactNode } from "react";
import { inspectorNoteClasses } from "../inspector-ui";
import { Button } from "../ui/Button";
import { InspectorDisclosure } from "./InspectorUI";

export function ResourceRemoval({
  description = "Apply removes this resource from the project configuration.",
  disabled,
  onReview,
  status,
  children,
}: {
  readonly description?: string;
  readonly disabled: boolean;
  readonly onReview: () => void;
  readonly status?: "modified";
  readonly children?: ReactNode;
}) {
  return (
    <InspectorDisclosure
      title="Remove resource"
      status={status}
      data-slot="resource-removal"
      contentClassName="grid gap-3"
    >
      <p className={inspectorNoteClasses}>{description}</p>
      {children}
      <Button
        type="button"
        variant="quiet"
        className="justify-self-start"
        disabled={disabled}
        onClick={onReview}
      >
        Review removal
      </Button>
    </InspectorDisclosure>
  );
}
