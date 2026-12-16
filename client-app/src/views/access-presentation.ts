import { Eye, Link2, Lock, UserRound, UsersRound, ShieldCheck, Pencil, Plus, Trash2, type LucideIcon } from "lucide-react";
import type { AccessWord } from "aws-studio/database/client-access";

export const FIELD_ACCESS_SHORTCUT = "⌘/Ctrl+.";

export const ACCESS_ICONS: Readonly<Record<AccessWord, LucideIcon>> = {
  "server-only": Lock,
  "read-only": Eye,
  owner: UserRound,
  members: UsersRound,
  via: Link2, role: ShieldCheck, read: Eye, write: Pencil, create: Plus, update: Pencil, delete: Trash2,
};

export const ACCESS_TONES: Readonly<Record<AccessWord, string>> = {
  "server-only": "text-refuse",
  "read-only": "text-local",
  owner: "text-(color:--access-owner)",
  members: "text-(color:--access-members)",
  via: "text-(color:--access-via)",
  role: "text-prod", read: "text-local", write: "text-dev", create: "text-dev", update: "text-dev", delete: "text-refuse",
};

export interface FieldAccessAnchor {
  readonly left: number;
  readonly right?: number;
  readonly top: number;
  readonly bottom: number;
  /** Live source target, so the popup can follow editor scrolling and layout changes. */
  readonly element?: Element;
}

/** Reserve space for popup growth without moving the popup or covering its invoker. */
export function placeAccessPopup(
  anchor: FieldAccessAnchor,
  viewport: { left: number; top: number; width: number; height: number },
  panel: { width: number; height: number },
): { left: number; top: number; maxHeight: number } {
  const margin = 12;
  const gap = 8;
  const leftEdge = viewport.left + margin;
  const rightEdge = viewport.left + viewport.width - margin;
  const topEdge = viewport.top + margin;
  const bottomEdge = viewport.top + viewport.height - margin;
  const ceiling = Math.max(0, Math.min(viewport.height * 0.84, bottomEdge - topEdge));
  const height = Math.min(panel.height, ceiling);
  const left = Math.max(leftEdge, Math.min(anchor.left, rightEdge - panel.width));
  const below = Math.max(topEdge, Math.min(anchor.bottom + gap, bottomEdge));
  const above = Math.max(topEdge, Math.min(anchor.top - gap, bottomEdge));
  const roomBelow = bottomEdge - below;
  const roomAbove = above - topEdge;

  if (roomBelow >= height) return { left, top: below, maxHeight: Math.min(roomBelow, ceiling) };
  if (roomAbove >= height) return { left, top: above - height, maxHeight: height };

  // A caret anchor has no right edge. Only place beside a physical invoker.
  if (anchor.right !== undefined) {
    const right = Math.max(leftEdge, anchor.right + gap);
    const leftOfAnchor = Math.min(rightEdge, anchor.left - gap) - panel.width;
    const top = Math.max(topEdge, Math.min(anchor.top, bottomEdge - height));
    const maxHeight = Math.min(ceiling, bottomEdge - top);
    if (right + panel.width <= rightEdge) return { left: right, top, maxHeight };
    if (leftOfAnchor >= leftEdge) return { left: leftOfAnchor, top, maxHeight };
  }

  // On a short viewport, use the largest remaining slot and scroll inside the popup.
  return roomAbove > roomBelow
    ? { left, top: topEdge, maxHeight: roomAbove }
    : { left, top: below, maxHeight: roomBelow };
}
