import { Check, CircleDashed, CircleDotDashed, CircleHelp, LoaderCircle, TriangleAlert, X } from "lucide-react";
import type { ChainStatus, ChainStatusShape, ChainStatusTone } from "../../graphql-chain";
import { cx } from "../../ui/classes";
import { toneClasses } from "../deploy/activity-model";

const icons = {
  passed: Check,
  failed: X,
  attention: TriangleAlert,
  pending: CircleDashed,
  unknown: CircleHelp,
  checking: LoaderCircle,
} as const;

/**
 * GraphQL status shapes, drawn like Activity's JobGlyph: success is a check, failure a cross,
 * anything to look at a warning triangle. The words beside it carry the meaning too. On a selected
 * gate the open ring takes a dot, like a chosen radio; the other shapes have no room for one.
 */
export function ChainStatusIcon({ shape, tone, size = 14, selected = false, className }: {
  readonly shape: ChainStatusShape;
  readonly tone: ChainStatusTone;
  readonly size?: number;
  readonly selected?: boolean;
  readonly className?: string;
}) {
  const dotted = selected && shape === "pending", Icon = dotted ? CircleDotDashed : icons[shape];
  return <Icon size={size} aria-hidden data-status-shape={shape} className={cx("flex-none", toneClasses[tone], shape === "checking" && "animate-spin motion-reduce:animate-none", dotted && "[&>circle]:fill-spotlight-ink [&>circle]:stroke-spotlight-ink [&>circle]:stroke-4", className)} />;
}

/** A status's icon and words in its tone. On a selected gate the words take the selection's ink and the icon keeps the tone. */
export function ChainStatusLabel({ status, selected = false, className }: { readonly status: ChainStatus; readonly selected?: boolean; readonly className?: string }) {
  return <span className={cx("inline-flex min-w-0 items-center gap-1.5", toneClasses[status.tone], className)}>
    <ChainStatusIcon shape={status.shape} tone={status.tone} selected={selected} />
    <span className={cx("min-w-0", selected && "text-spotlight-ink")}>{status.label}</span>
  </span>;
}
