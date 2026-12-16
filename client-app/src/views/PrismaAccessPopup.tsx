import { useLayoutEffect, useRef, type ReactNode } from "react";
import { overlayRadiusClass } from "../ui/Surface";
import { placeAccessPopup, type FieldAccessAnchor } from "./access-presentation";

/** Keep the source layout intact when opening policy controls from a pill, a line or the diagram. */
export function PrismaAccessPopup({ anchor, matrix, label, children, onClose }: {
  anchor: FieldAccessAnchor;
  matrix: boolean;
  label: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const popup = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const dialog = popup.current!;
    dialog.showModal();
    dialog.focus({ preventScroll: true });
    return () => dialog.close();
  }, []);

  useLayoutEffect(() => {
    const dialog = popup.current!;
    const viewport = window.visualViewport;
    let panel: { width: number; height: number } | undefined;
    let measuredWidth = 0;
    const place = () => {
      const bounds = {
        left: viewport?.offsetLeft ?? 0,
        top: viewport?.offsetTop ?? 0,
        width: viewport?.width ?? window.innerWidth,
        height: viewport?.height ?? window.innerHeight,
      };
      if (!panel || measuredWidth !== bounds.width) {
        measuredWidth = bounds.width;
        dialog.style.maxWidth = `${Math.max(0, bounds.width - 24)}px`;
        dialog.style.maxHeight = "none";
        const { width, height } = dialog.getBoundingClientRect();
        panel = { width, height };
      }
      const origin = anchor.element?.isConnected && anchor.element.getClientRects().length
        ? anchor.element.getBoundingClientRect() : anchor;
      const { left, top, maxHeight } = placeAccessPopup(origin, bounds, panel);
      dialog.style.left = `${left}px`;
      dialog.style.top = `${top}px`;
      dialog.style.maxHeight = `${maxHeight}px`;
    };
    place();
    const scroll = (event: Event) => { if (event.target instanceof Node && !dialog.contains(event.target)) place(); };
    document.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", place);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      document.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", place);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
    };
  }, [anchor, matrix]);

  return <dialog ref={popup} id="prisma-access-popup" aria-label={label} tabIndex={-1} data-ui="access-rule-popup"
    className={`${overlayRadiusClass} fixed inset-auto m-0 max-h-[min(84dvh,calc(100dvh-24px))] max-w-[calc(100vw-24px)] flex-col overflow-hidden border border-rule-strong bg-sheet p-0 text-ink shadow-popover outline-none backdrop:bg-transparent open:flex ${matrix ? "w-[min(52rem,calc(100vw-24px))]" : "w-[min(28rem,calc(100vw-24px))]"}`}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    onKeyDown={(event) => {
      if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); onClose(); }
    }}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
  >{children}</dialog>;
}
