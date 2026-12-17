import { readdirSync, readFileSync, lstatSync } from "node:fs";
import path from "node:path";

/** Long enough for a README's opening paragraph, short enough to sit in every Conversation capture. */
export const PROJECT_SUMMARY_LIMIT = 600;
const README_READ_LIMIT = 256 * 1024;

const notProse = /^(#|!\[|\[!\[|<|\||[-*+]\s|\d+[.)]\s|>|(?:-\s*){3,}$|(?:\*\s*){3,}$|(?:_\s*){3,}$)/;

/**
 * The README's opening prose paragraph, as plain text: the project's own account of what it is.
 * Headings, badges, HTML, tables, lists, quotes and code are skipped. Text only; nothing executes.
 */
export function projectSummaryFrom(markdown: string): string | undefined {
  const lines = markdown.replace(/^﻿/, "").replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/);
  let fence: string | undefined;
  let paragraph: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    const marker = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) { if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined; continue; }
    if (marker) { if (paragraph.length) break; fence = marker; continue; }
    // A setext underline turns the lines above it into a heading.
    if (/^(=+|-+)$/.test(line) && paragraph.length) { paragraph = []; continue; }
    if (!line || notProse.test(line)) { if (paragraph.length) break; continue; }
    paragraph.push(line);
  }
  const plain = paragraph.join(" ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return undefined;
  if (plain.length <= PROJECT_SUMMARY_LIMIT) return plain;
  const head = plain.slice(0, PROJECT_SUMMARY_LIMIT - 1);
  const sentence = head.lastIndexOf(". ");
  if (sentence >= PROJECT_SUMMARY_LIMIT / 2) return head.slice(0, sentence + 1);
  const word = head.lastIndexOf(" ");
  return `${head.slice(0, word > 0 ? word : head.length)}…`;
}

/** The project root's README summary for the snapshot. Never throws: a project may have no README. */
export function readProjectSummary(root: string): { readonly text: string; readonly file: string } | undefined {
  try {
    const file = readdirSync(root).find((name) => /^readme\.md$/i.test(name));
    if (!file) return undefined;
    const absolute = path.join(root, file);
    const stats = lstatSync(absolute);
    if (!stats.isFile() || stats.nlink !== 1 || stats.size > README_READ_LIMIT) return undefined;
    const text = projectSummaryFrom(readFileSync(absolute, "utf8"));
    return text ? { text, file } : undefined;
  } catch {
    return undefined;
  }
}
