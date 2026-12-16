import { ReceiptText, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { IconButton } from "../../ui/IconButton";
import { wrapPopoverTab } from "../../ui/Popover";
import { popoverTitleClasses } from "../../ui/Surface";
import { mapDockPopoverClasses, mapFloatingButtonClasses } from "../map-styles";

export function CostEstimates() {
  const id = useId();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus({ preventScroll: true });
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  return (
    <div
      ref={root}
      data-ui="landscape-billing"
      className="pointer-events-auto relative z-5 shrink-0"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={mapFloatingButtonClasses}
        aria-label="Billing"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title="Billing"
        onClick={() => setOpen((value) => !value)}
      >
        <ReceiptText size={20} strokeWidth={1.75} aria-hidden />
      </button>
      {open ? (
        <div
          id={id}
          role="dialog"
          aria-labelledby={`${id}-title`}
          aria-describedby={`${id}-description`}
          className={mapDockPopoverClasses}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              close();
            } else wrapPopoverTab(event);
          }}
        >
          <div className="flex items-center justify-between gap-3">
            <h2 id={`${id}-title`} className={popoverTitleClasses}>Cost estimates</h2>
            <IconButton
              ref={closeButton}
              type="button"
              aria-label="Close cost estimates"
              variant="quiet"
              size="compact"
              onClick={close}
            >
              <X size={16} aria-hidden />
            </IconButton>
          </div>
          <p id={`${id}-description`} className="mt-2 mb-0 text-caption text-map-muted">
            AWS cost estimates will appear here.
          </p>
        </div>
      ) : null}
    </div>
  );
}
