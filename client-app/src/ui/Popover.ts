import type { KeyboardEvent } from "react";

/** Keep sequential keyboard focus in a dialog until it is dismissed. */
export function wrapPopoverTab(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "Tab" || event.defaultPrevented) return;
  const stops = [...event.currentTarget.querySelectorAll<HTMLElement>(
    "a[href], button, input, select, textarea, summary, [tabindex]",
  )].filter(element =>
    element.tabIndex >= 0 &&
    !element.matches(":disabled") &&
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === "visible"
  );
  const first = stops[0];
  const last = stops.at(-1);
  if (!first || !last) return;
  const active = document.activeElement;
  const wrap = event.shiftKey
    ? active === first || !stops.some(element => element === active)
    : active === last;
  if (!wrap) return;
  event.preventDefault();
  (event.shiftKey ? last : first).focus();
}
