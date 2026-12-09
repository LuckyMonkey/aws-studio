import { Component, type ErrorInfo, type ReactNode } from "react";
import type { Block, DecorationTone } from "../../shared/plugins";
import { basePath } from "./paths";
import { GraphView } from "./graph-block";

/**
 * Studio-internal links (`/...`) live under the page's base path; https links open outside.
 * `{studio:path}`, `{studio:url}` and `{studio:selected}` are filled in from where the person is.
 */
export function studioHref(href: string, selected?: string): string {
  const here = typeof window === "undefined" ? "" : window.location.pathname + window.location.search;
  const url = typeof window === "undefined" ? "" : window.location.href;
  const filled = href
    .replaceAll("{studio:path}", encodeURIComponent(here))
    .replaceAll("{studio:url}", encodeURIComponent(url))
    .replaceAll("{studio:selected}", encodeURIComponent(selected ?? ""));
  return filled.startsWith("/") ? `${basePath()}${filled.slice(1)}` : filled;
}

/**
 * Draws plugin blocks with Studio's own elements. Plugins send data, never HTML.
 * Every container carries `data-studio-plugin`, which is what a plugin's scoped
 * stylesheet is confined to, and `data-ui="plugin-block-*"` hooks for theming.
 */

const toneClass: Record<DecorationTone, string> = {
  neutral: "text-graphite",
  good: "text-accept",
  warn: "text-caution",
  bad: "text-refuse",
  info: "text-dev",
};

function tip(props: { readonly tooltip?: string; readonly more?: string }) {
  return props.tooltip ? { "data-tip": props.tooltip, ...(props.more ? { "data-tip-more": props.more } : {}) } : {};
}

export function PluginBlocks({ plugin, blocks, onEntity }: { readonly plugin: string; readonly blocks: readonly Block[]; readonly onEntity?: (ref: string) => void }) {
  return (
    <PluginBoundary plugin={plugin}>
      <div data-studio-plugin={plugin} data-ui="plugin-blocks" className="grid gap-3 text-body text-ink">
        {blocks.map((block, index) => <BlockView key={index} block={block} onEntity={onEntity} />)}
      </div>
    </PluginBoundary>
  );
}

function BlockView({ block, onEntity }: { readonly block: Block; readonly onEntity?: (ref: string) => void }): ReactNode {
  switch (block.type) {
    case "heading": {
      const Tag = block.level === 4 ? "h4" : block.level === 3 ? "h3" : "h2";
      return <Tag data-ui="plugin-block-heading" className="m-0 font-condensed text-step1 font-semibold">{block.text}</Tag>;
    }
    case "text":
      return <p data-ui="plugin-block-text" className={`m-0 leading-relaxed whitespace-pre-line ${block.tone ? toneClass[block.tone] : ""}`}>{block.text}</p>;
    case "markdown":
      // Rendered as plain text with line breaks; no HTML from plugins.
      return <p data-ui="plugin-block-text" className="m-0 leading-relaxed whitespace-pre-line">{block.text}</p>;
    case "kv":
      return (
        <dl data-ui="plugin-block-kv" className="m-0 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1">
          {block.items.map((item, index) => [
            <dt key={`k${index}`} className="text-graphite text-label" {...tip(item)}>{item.key}</dt>,
            <dd key={`v${index}`} className="m-0 wrap-anywhere">{item.value}</dd>,
          ])}
        </dl>
      );
    case "table":
      return (
        <div data-ui="plugin-block-table" className="overflow-x-auto">
          <table className="w-full border-collapse text-label">
            <thead><tr>{block.columns.map(column => <th key={column} className="border-b border-rule px-2 py-1 text-left font-medium text-graphite">{column}</th>)}</tr></thead>
            <tbody>{block.rows.map((row, index) => <tr key={index}>{row.map((cell, cellIndex) => <td key={cellIndex} className="border-b border-rule px-2 py-1 align-top wrap-anywhere">{cell}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    case "list": {
      const Tag = block.ordered ? "ol" : "ul";
      return <Tag data-ui="plugin-block-list" className="m-0 grid gap-1 pl-5">{block.items.map((item, index) => <li key={index}>{item}</li>)}</Tag>;
    }
    case "badge":
      return <span data-ui="plugin-block-badge" {...tip(block)} className={`inline-flex w-fit items-center rounded-full border border-rule px-2 py-0.5 text-caption font-medium ${block.tone ? toneClass[block.tone] : "text-graphite"}`}>{block.text}</span>;
    case "metric":
      return (
        <div data-ui="plugin-block-metric" {...tip(block)} className="grid gap-0.5">
          <span className="text-caption text-graphite">{block.label}</span>
          <span className={`font-condensed text-step2 font-semibold ${block.tone ? toneClass[block.tone] : ""}`}>{block.value}</span>
        </div>
      );
    case "link":
      return <a data-ui="plugin-block-link" {...tip(block)} className="w-fit text-dev underline-offset-2 hover:underline" href={studioHref(block.href)} {...(block.href.startsWith("https://") ? { target: "_blank", rel: "noreferrer noopener" } : {})}>{block.text}</a>;
    case "entity":
      return <button type="button" data-ui="plugin-block-entity" className="w-fit cursor-pointer border-0 bg-transparent p-0 text-left text-dev underline-offset-2 hover:underline" onClick={() => onEntity?.(block.ref)}>{block.text}</button>;
    case "code":
      return <pre data-ui="plugin-block-code" className="m-0 overflow-x-auto rounded-md bg-wash p-2 font-mono text-caption">{block.text}</pre>;
    case "divider":
      return <hr data-ui="plugin-block-divider" className="m-0 border-0 border-t border-rule" />;
    case "graph":
      return <GraphView block={block} />;
    case "group":
      return (
        <details data-ui="plugin-block-group" open={!block.collapsed} className="grid gap-2">
          {block.title ? <summary className="cursor-pointer font-medium">{block.title}</summary> : null}
          <div className="mt-2 grid gap-3">{block.blocks.map((child, index) => <BlockView key={index} block={child} onEntity={onEntity} />)}</div>
        </details>
      );
  }
}

/** One plugin's failure stays inside its own slot. */
export class PluginBoundary extends Component<{ readonly plugin: string; readonly children: ReactNode }, { readonly error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error(`Plugin ${this.props.plugin} failed to render`, error, info.componentStack); }
  render() {
    if (!this.state.error) return this.props.children;
    return <p role="status" data-ui="plugin-failed" className="m-0 text-caption text-refuse">The {this.props.plugin} plugin could not be shown here.</p>;
  }
}
