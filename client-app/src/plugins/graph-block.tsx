import type { GraphBlock, GraphNode } from "../../shared/plugins";
import { studioHref } from "./blocks";

/**
 * A plugin's directed graph, drawn the way its own app draws it: boxes at the positions the plugin gives,
 * connections as slack ropes from a box's right edge to the next box's left edge (a loop underneath when one
 * runs backwards). Read-only: a box is at most a link. Everything carries data attributes (`data-graph-node`,
 * `data-status`, `data-kind`) so the plugin's own stylesheet gives it its app's look.
 */

const PAD = 24;

/** A rope between two anchors and where its label sits (as the source app computes it). */
export function rope(x1: number, y1: number, x2: number, y2: number, nodeHeight: number): { d: string; mx: number; my: number } {
  const dx = x2 - x1, dy = y2 - y1, dist = Math.sqrt(dx * dx + dy * dy), sag = Math.min(78, 16 + dist * 0.22);
  if (dx < 30) {
    const low = Math.max(y1, y2) + nodeHeight / 2 + 34 + Math.min(60, Math.abs(dx) * 0.08), mid = (x1 + x2) / 2;
    return { d: `M${x1} ${y1} C${x1 + 60} ${y1} ${x1 + 60} ${low} ${mid} ${low} C${x2 - 60} ${low} ${x2 - 60} ${y2} ${x2} ${y2}`, mx: mid, my: low };
  }
  const h = Math.max(24, dx * 0.34), c1x = x1 + h, c1y = y1 + sag, c2x = x2 - h, c2y = y2 + sag;
  const t = 0.38, u = 1 - t, bz = (p0: number, p1: number, p2: number, p3: number) => u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
  return { d: `M${x1} ${y1} C${c1x} ${c1y} ${c2x} ${c2y} ${x2} ${y2}`, mx: bz(x1, c1x, c2x, x2), my: bz(y1, c1y, c2y, y2) };
}

export function GraphView({ block }: { readonly block: GraphBlock }) {
  const w = block.nodeWidth, h = block.nodeHeight;
  const byId = new Map<string, GraphNode>(block.nodes.map(node => [node.id, node]));
  const xs = block.nodes.map(node => node.x), ys = block.nodes.map(node => node.y);
  const minX = Math.min(...xs) - PAD, minY = Math.min(...ys) - PAD;
  // room below for loops that run backwards
  const width = Math.max(...xs) + w + PAD - minX, height = Math.max(...ys) + h + PAD + 110 - minY;
  const kinds = [...new Set(block.edges.map(edge => edge.kind ?? "edge"))];
  const label = block.title ?? "Graph";
  return (
    <figure data-ui="plugin-block-graph" className="m-0 grid gap-1.5">
      {block.title || block.href ? (
        <figcaption className="flex items-baseline justify-between gap-2 text-label">
          {block.title ? <span className="font-medium">{block.title}</span> : <span />}
          {block.href ? <a className="text-dev underline-offset-2 hover:underline" href={studioHref(block.href)} {...(block.href.startsWith("https://") ? { target: "_blank", rel: "noreferrer noopener" } : {})}>Open ↗</a> : null}
        </figcaption>
      ) : null}
      <div data-graph-canvas className="overflow-auto rounded-md border border-rule bg-wash" style={{ maxHeight: 420 }}>
        <svg role="img" aria-label={`${label}: ${block.nodes.length} steps, ${block.edges.length} connections`} viewBox={`${minX} ${minY} ${width} ${height}`}
          width={width} height={height} className="block max-w-none" style={{ minWidth: Math.min(width, 320) }}>
          <defs>
            {kinds.map(kind => (
              <marker key={kind} id={`graph-arrow-${kind}`} data-kind={kind} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0 0 L10 5 L0 10 z" data-graph-arrow fill="currentColor" />
              </marker>
            ))}
          </defs>
          <g data-graph-edges fill="none">
            {block.edges.map((edge, index) => {
              const a = byId.get(edge.from), b = byId.get(edge.to);
              if (!a || !b) return null;
              const r = rope(a.x + w, a.y + h / 2, b.x, b.y + h / 2, h), kind = edge.kind ?? "edge";
              return (
                <g key={index} data-graph-edge data-kind={kind} className="text-graphite">
                  <path d={r.d} stroke="currentColor" strokeWidth={1.6} markerEnd={`url(#graph-arrow-${kind})`} />
                  {edge.label ? (
                    <g transform={`translate(${r.mx.toFixed(1)} ${r.my.toFixed(1)})`} data-graph-label>
                      <rect x={-(edge.label.length * 3.1 + 7)} y={-8} width={edge.label.length * 6.2 + 14} height={16} rx={8} className="fill-sheet" stroke="currentColor" strokeOpacity={0.35} />
                      <text textAnchor="middle" y={4} fontSize={10} className="fill-graphite" stroke="none">{edge.label}</text>
                    </g>
                  ) : null}
                </g>
              );
            })}
          </g>
          <g data-graph-nodes>
            {block.nodes.map(node => {
              const body = (
                <g data-graph-node data-status={node.status} transform={`translate(${node.x} ${node.y})`}>
                  <title>{node.tooltip ? `${node.tooltip}${node.more ? `\n${node.more}` : ""}` : node.title}</title>
                  <rect width={w} height={h} rx={10} data-graph-box className="fill-sheet stroke-rule" strokeWidth={1.2} />
                  <rect width={4} height={h - 6} y={3} x={1.5} rx={2} data-graph-stripe className="fill-rule" />
                  {node.icon ? <text x={12} y={h / 2 + 5} fontSize={15} data-graph-icon>{node.icon}</text> : null}
                  <foreignObject x={node.icon ? 34 : 12} y={4} width={w - (node.icon ? 34 : 12) - (node.badge ? 30 : 10)} height={h - 8}>
                    <div data-graph-title className="flex h-full items-center text-caption leading-tight font-semibold text-ink" style={{ overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", paddingTop: (h - 8) / 2 - 15 }}>{node.title}</div>
                  </foreignObject>
                  {node.badge ? (
                    <g transform={`translate(${w - 18} ${h / 2})`} data-graph-badge data-badge={node.badge}>
                      <circle r={10} className="fill-wash stroke-rule" />
                      <text textAnchor="middle" y={4} fontSize={10} fontWeight={700} className="fill-graphite">{node.badge}</text>
                    </g>
                  ) : null}
                  {node.flag ? <text x={w - 6} y={2} fontSize={13} textAnchor="end" data-graph-flag>{node.flag}</text> : null}
                </g>
              );
              return node.href
                ? <a key={node.id} href={studioHref(node.href)} {...(node.href.startsWith("https://") ? { target: "_blank", rel: "noreferrer noopener" } : {})} aria-label={node.title}>{body}</a>
                : <g key={node.id}>{body}</g>;
            })}
          </g>
        </svg>
      </div>
    </figure>
  );
}
