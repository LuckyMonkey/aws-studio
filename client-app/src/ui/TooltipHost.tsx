import { useEffect } from "react";

/**
 * Delayed-expansion tooltips, the same behaviour as fridge.run's tips.js (and
 * Freon's): `data-tip` shows its short line at once; holding over it unfolds
 * `data-tip-more` a moment later, so passing over things stays quiet.
 *
 * - `data-tip-side="right"` places it beside the element when there is room.
 * - The element's `--fc` colour (a place colour) becomes the tooltip's accent `--tc`.
 * - The entrance replays for each new target. No tooltips on touch screens.
 * - `adoptTitles`: elements with a native `title` get the same tooltip; the
 *   title moves to `data-tip` while hovered, so the browser's own never doubles
 *   it, and is put back when this host is removed.
 *
 * Event-delegated: plugin blocks, toolbar items and Studio's own controls all get
 * it with no code of their own. Plugins restyle it through `[data-ui="tooltip"]`.
 */
export function TooltipHost({ adoptTitles = false }: { readonly adoptTitles?: boolean }) {
  useEffect(() => {
    if (window.matchMedia?.("(hover: none)").matches) return;
    if (document.querySelector('[data-ui="tooltip"]')) return;
    const box = document.createElement("div");
    box.className = "studio-tip";
    box.dataset.ui = "tooltip";
    box.setAttribute("role", "tooltip");
    box.hidden = true;
    box.append(document.createElement("b"), document.createElement("span"), document.createElement("i"));
    document.body.appendChild(box);

    const adopted = new Set<HTMLElement>();
    let target: HTMLElement | null = null;
    let expandTimer = 0;
    let leaveTimer = 0;
    const selector = adoptTitles ? "[data-tip], [title]" : "[data-tip]";
    const find = (node: EventTarget | null): HTMLElement | null => {
      if (!(node instanceof Element)) return null;
      const element = node.closest<HTMLElement>(selector);
      if (!element) return null;
      // A native title becomes the short line; aria-description keeps it for screen readers.
      if (!element.dataset.tip && element.title) {
        element.dataset.tip = element.title;
        element.dataset.tipAdopted = element.title;
        if (!element.hasAttribute("aria-description") && !element.hasAttribute("aria-label")) element.setAttribute("aria-description", element.title);
        element.removeAttribute("title");
        adopted.add(element);
      }
      return element.dataset.tip ? element : null;
    };
    const hide = () => {
      window.clearTimeout(expandTimer); window.clearTimeout(leaveTimer);
      target = null; box.hidden = true; box.classList.remove("more");
    };
    const place = () => {
      if (!target || !target.isConnected) { hide(); return; }
      const anchor = target.getBoundingClientRect();
      const width = box.offsetWidth, height = box.offsetHeight;
      const vw = window.visualViewport?.width ?? window.innerWidth, vh = window.visualViewport?.height ?? window.innerHeight;
      if (target.dataset.tipSide === "right" && anchor.right + 14 + width < vw) {
        const top = Math.max(6, anchor.top + anchor.height / 2 - height / 2);
        box.classList.add("right"); box.classList.remove("below");
        box.style.left = `${Math.round(anchor.right + 14 + window.scrollX)}px`;
        box.style.top = `${Math.round(top + window.scrollY)}px`;
        box.style.setProperty("--ay", `${Math.round(Math.max(12, Math.min(height - 12, anchor.top + anchor.height / 2 - top)))}px`);
        return;
      }
      box.classList.remove("right");
      const center = anchor.left + anchor.width / 2;
      const left = Math.max(6, Math.min(vw - width - 6, center - width / 2));
      let top = anchor.top - height - 9;
      const below = top < 4;
      if (below) top = anchor.bottom + 9;
      box.classList.toggle("below", below);
      box.style.left = `${Math.round(left + window.scrollX)}px`;
      box.style.top = `${Math.round(Math.min(Math.max(6, top), vh - height - 6) + window.scrollY)}px`;
      box.style.setProperty("--ax", `${Math.round(Math.max(10, Math.min(width - 10, center - left)))}px`);
    };
    const show = (element: HTMLElement) => {
      window.clearTimeout(leaveTimer);
      if (target === element) return;
      target = element; window.clearTimeout(expandTimer);
      box.querySelector("b")!.textContent = element.dataset.tip ?? "";
      const accent = getComputedStyle(element).getPropertyValue("--fc").trim();
      if (accent) box.style.setProperty("--tc", accent); else box.style.removeProperty("--tc");
      box.style.animation = "none"; void box.offsetWidth; box.style.animation = "";
      const more = element.dataset.tipMore ?? "";
      box.querySelector("span")!.textContent = more;
      box.classList.remove("more"); box.classList.toggle("has-more", Boolean(more));
      box.hidden = false; place();
      if (more) expandTimer = window.setTimeout(() => { box.classList.add("more"); place(); }, 1100);
    };
    const soon = () => { window.clearTimeout(leaveTimer); leaveTimer = window.setTimeout(hide, box.classList.contains("more") ? 160 : 0); };
    const over = (event: PointerEvent) => { const element = find(event.target); if (element) show(element); else if (target) soon(); };
    const out = (event: PointerEvent) => { if (!target) return; if ((!event.relatedTarget || !target.contains(event.relatedTarget as Node)) && find(event.relatedTarget) !== target) soon(); };
    const focus = (event: FocusEvent) => { const element = find(event.target); if (element?.matches(":focus-visible")) show(element); };
    const scroll = () => { if (target) place(); };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerout", out);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", hide);
    document.addEventListener("pointerdown", hide, true);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", scroll);
    return () => {
      hide(); box.remove();
      for (const element of adopted) {
        if (element.dataset.tipAdopted !== undefined) {
          element.title = element.dataset.tipAdopted;
          if (element.dataset.tip === element.dataset.tipAdopted) delete element.dataset.tip;
          if (element.getAttribute("aria-description") === element.dataset.tipAdopted) element.removeAttribute("aria-description");
          delete element.dataset.tipAdopted;
        }
      }
      document.removeEventListener("pointerover", over); document.removeEventListener("pointerout", out);
      document.removeEventListener("focusin", focus); document.removeEventListener("focusout", hide);
      document.removeEventListener("pointerdown", hide, true); window.removeEventListener("scroll", scroll, true); window.removeEventListener("resize", scroll);
    };
  }, [adoptTitles]);
  return null;
}
