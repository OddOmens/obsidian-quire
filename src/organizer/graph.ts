// Quire's graph of a space: each page a dot, each [[link]] between pages a
// line, laid out by the same force simulation and settings Quire uses
// (frontend/src/pages/graph.tsx). Pages are coloured by the top-level page
// they sit under. Hover a page to light up its links, click to open it,
// drag to move pages or the view, and scroll to zoom. It's built from the
// links Obsidian has indexed, so it works offline.

import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import { debounce, ItemView, setIcon, TFile, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import type QuirePlugin from "../main";
import { isSyncablePage, spaceOf, titleOf } from "../paths";

export const GRAPH_VIEW = "quire-graph";

type Node = SimulationNodeDatum & { id: string; file: TFile; title: string; group: string; links: number; r: number };
type Edge = SimulationLinkDatum<Node>;

/** Colours for the top-level groups, from the theme (Quire uses its chart colours). */
const PALETTE = ["--color-blue", "--color-purple", "--color-green", "--color-orange", "--color-pink", "--color-cyan", "--color-yellow", "--color-red"];

export interface GraphData {
	nodes: { path: string; file: TFile; title: string; group: string; links: number }[];
	edges: { source: string; target: string }[];
}

/**
 * The pages of a space and the links between them, from Obsidian's index.
 * Links are counted once per pair of pages, whichever way they point.
 */
export function spaceGraph(plugin: QuirePlugin, space: string): GraphData {
	const files = new Map<string, TFile>();
	for (const file of plugin.app.vault.getMarkdownFiles()) {
		const q = plugin.paths.toQuire(file.path);
		if (q !== null && isSyncablePage(q) && spaceOf(q) === space) files.set(file.path, file);
	}
	const pairs = new Set<string>();
	const edges: GraphData["edges"] = [];
	const degree = new Map<string, number>();
	for (const [source, targets] of Object.entries(plugin.app.metadataCache.resolvedLinks)) {
		if (!files.has(source)) continue;
		for (const target of Object.keys(targets)) {
			if (target === source || !files.has(target)) continue;
			const key = source < target ? `${source}\n${target}` : `${target}\n${source}`;
			if (pairs.has(key)) continue;
			pairs.add(key);
			edges.push({ source, target });
			degree.set(source, (degree.get(source) ?? 0) + 1);
			degree.set(target, (degree.get(target) ?? 0) + 1);
		}
	}
	const nodes = [...files.entries()].map(([path, file]) => {
		const q = plugin.paths.toQuire(path) as string;
		const parts = q.split("/");
		// The top-level page a page sits under; "" for top-level pages themselves.
		const group = parts.length > 2 ? parts[1] : "";
		return { path, file, title: titleOf(q), group, links: degree.get(path) ?? 0 };
	});
	return { nodes, edges };
}

export class QuireGraphView extends ItemView {
	private space = "";
	private sim: Simulation<Node, Edge> | null = null;
	private cleanup: (() => void) | null = null;
	private readonly rebuildSoon = debounce(() => this.render(), 1500, true);

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: QuirePlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return GRAPH_VIEW;
	}

	getDisplayText(): string {
		return this.space ? `Graph: ${this.space}` : "Graph";
	}

	override getIcon(): string {
		return "network";
	}

	override async setState(state: { space?: string }, result: ViewStateResult): Promise<void> {
		this.space = state?.space ?? "";
		await super.setState(state, result);
		this.render();
	}

	override getState(): Record<string, unknown> {
		return { space: this.space };
	}

	override async onOpen(): Promise<void> {
		this.registerEvent(this.app.metadataCache.on("resolved", () => this.rebuildSoon()));
		this.render();
	}

	override async onClose(): Promise<void> {
		this.stop();
	}

	private stop(): void {
		this.sim?.stop();
		this.sim = null;
		this.cleanup?.();
		this.cleanup = null;
	}

	render(): void {
		this.stop();
		const root = this.contentEl;
		root.empty();
		root.addClass("quire-graph");
		if (!this.space) return;

		const data = spaceGraph(this.plugin, this.space);
		const header = root.createDiv({ cls: "quire-graph-header" });
		setIcon(header.createSpan({ cls: "quire-icon" }), "network");
		header.createSpan({ text: "Graph", cls: "quire-graph-title" });
		header.createSpan({ text: `· ${this.space}`, cls: "quire-muted" });
		header.createSpan({ text: `${data.nodes.length} notes · ${data.edges.length} links`, cls: "quire-muted quire-graph-count" });

		const wrap = root.createDiv({ cls: "quire-graph-canvas" });
		// Lets touch drags move pages and the view instead of scrolling the pane.
		wrap.style.touchAction = "none";
		const canvas = wrap.createEl("canvas");
		const groups = this.groups(data);
		const colours = this.colours(groups);
		this.renderLegend(wrap, groups, colours);
		const fit = wrap.createDiv({ cls: "clickable-icon quire-graph-fit", attr: { "aria-label": "Fit to screen" } });
		setIcon(fit, "maximize-2");

		this.draw(canvas, wrap, data, colours, () => fit);
	}

	/** Top-level groups, biggest first, as Quire orders its legend. */
	private groups(data: GraphData): string[] {
		const counts = new Map<string, number>();
		for (const n of data.nodes) if (n.group) counts.set(n.group, (counts.get(n.group) ?? 0) + 1);
		return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g);
	}

	private colours(groups: string[]): Map<string, string> {
		const css = getComputedStyle(document.body);
		return new Map(groups.map((g, i) => [g, css.getPropertyValue(PALETTE[i % PALETTE.length]).trim() || "#888"]));
	}

	private renderLegend(wrap: HTMLElement, groups: string[], colours: Map<string, string>): void {
		const legend = wrap.createDiv({ cls: "quire-graph-legend" });
		if (!groups.length) {
			legend.createSpan({ text: "Link notes with [[ ]] to see them connect.", cls: "quire-muted" });
			return;
		}
		for (const g of groups.slice(0, 12)) {
			const item = legend.createSpan({ cls: "quire-graph-legend-item" });
			item.createSpan({ cls: "quire-graph-dot" }).style.background = colours.get(g) ?? "";
			item.createSpan({ text: g });
		}
		const top = legend.createSpan({ cls: "quire-graph-legend-item quire-muted" });
		top.createSpan({ cls: "quire-graph-dot is-top" });
		top.createSpan({ text: "top level" });
	}

	private draw(canvas: HTMLCanvasElement, wrap: HTMLElement, data: GraphData, colours: Map<string, string>, fitButton: () => HTMLElement): void {
		const ctx = canvas.getContext("2d");
		if (!ctx) return;
		const css = getComputedStyle(document.body);
		const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
		const fg = v("--text-normal", "#ddd");
		const bg = v("--background-primary", "#1e1e1e");
		const accent = v("--interactive-accent", "#7c3aed");
		const line = v("--background-modifier-border", "#444");
		const muted = v("--text-muted", "#999");

		const nodes: Node[] = data.nodes.map((n) => ({ id: n.path, file: n.file, title: n.title, group: n.group, links: n.links, r: 3.5 + Math.sqrt(n.links) * 2.2 }));
		const byId = new Map(nodes.map((n) => [n.id, n]));
		const edges: Edge[] = data.edges.map((e) => ({ source: byId.get(e.source)!, target: byId.get(e.target)! }));
		const neighbours = new Map<string, Set<string>>();
		for (const e of data.edges) {
			if (!neighbours.has(e.source)) neighbours.set(e.source, new Set());
			if (!neighbours.has(e.target)) neighbours.set(e.target, new Set());
			neighbours.get(e.source)!.add(e.target);
			neighbours.get(e.target)!.add(e.source);
		}

		let width = 0;
		let height = 0;
		const view = { x: 0, y: 0, k: 1 };
		let hover: Node | null = null;

		const sim = forceSimulation(nodes)
			.force("link", forceLink<Node, Edge>(edges).distance(70).strength(0.5))
			.force("charge", forceManyBody().strength(-220))
			.force("center", forceCenter(0, 0))
			.force("collide", forceCollide<Node>().radius((d) => d.r + 6))
			.force("x", forceX(0).strength(0.06))
			.force("y", forceY(0).strength(0.06));
		this.sim = sim;

		const paint = () => {
			const dpr = window.devicePixelRatio || 1;
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.clearRect(0, 0, width, height);
			ctx.translate(width / 2 + view.x, height / 2 + view.y);
			ctx.scale(view.k, view.k);
			const near = hover ? (neighbours.get(hover.id) ?? new Set<string>()) : null;
			const lit = (n: Node) => !hover || n === hover || near!.has(n.id);

			for (const e of edges) {
				const s = e.source as Node;
				const t = e.target as Node;
				const on = hover !== null && (s === hover || t === hover);
				ctx.globalAlpha = hover ? (on ? 0.9 : 0.12) : 0.7;
				ctx.strokeStyle = on ? accent : line;
				ctx.lineWidth = (on ? 1.6 : 1) / Math.sqrt(view.k);
				ctx.beginPath();
				ctx.moveTo(s.x!, s.y!);
				ctx.lineTo(t.x!, t.y!);
				ctx.stroke();
			}
			for (const n of nodes) {
				const c = colours.get(n.group) ?? muted;
				ctx.globalAlpha = lit(n) ? 1 : 0.18;
				if (n === hover) {
					ctx.beginPath();
					ctx.arc(n.x!, n.y!, n.r + 5, 0, Math.PI * 2);
					ctx.fillStyle = c;
					ctx.globalAlpha = 0.18;
					ctx.fill();
					ctx.globalAlpha = 1;
				}
				ctx.beginPath();
				ctx.arc(n.x!, n.y!, n.r, 0, Math.PI * 2);
				ctx.fillStyle = c;
				ctx.fill();
				ctx.lineWidth = 1.5 / view.k;
				ctx.strokeStyle = bg;
				ctx.stroke();
			}
			// Labels: all of them for small graphs or when zoomed in, else the busier pages.
			ctx.textAlign = "center";
			ctx.textBaseline = "top";
			for (const n of nodes) {
				const show = hover ? lit(n) : nodes.length <= 60 || view.k > 1.15 || n.links >= 4;
				if (!show) continue;
				const size = Math.round(((n === hover ? 13 : 11.5) / Math.max(view.k, 0.8)) * 2) / 2;
				ctx.font = `${n === hover ? 600 : 500} ${size}px ${v("--font-interface", "system-ui, sans-serif")}`;
				ctx.globalAlpha = hover && !lit(n) ? 0.2 : n === hover ? 1 : 0.78;
				ctx.fillStyle = fg;
				ctx.fillText(n.title, n.x!, n.y! + n.r + 3);
			}
			ctx.globalAlpha = 1;
		};
		sim.on("tick", paint);

		const resize = () => {
			const rect = wrap.getBoundingClientRect();
			width = rect.width;
			height = rect.height;
			const dpr = window.devicePixelRatio || 1;
			canvas.width = Math.round(width * dpr);
			canvas.height = Math.round(height * dpr);
			canvas.style.width = `${width}px`;
			canvas.style.height = `${height}px`;
			paint();
		};
		const observer = new ResizeObserver(resize);
		observer.observe(wrap);
		resize();

		/** Zooms and pans so every page fits, with a margin. */
		const fit = () => {
			if (!nodes.length || !width) return;
			const xs = nodes.map((n) => n.x ?? 0);
			const ys = nodes.map((n) => n.y ?? 0);
			const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
			const k = Math.min(2, Math.max(0.1, Math.min(width / (maxX - minX + 120), height / (maxY - minY + 120))));
			view.k = k;
			view.x = -((minX + maxX) / 2) * k;
			view.y = -((minY + maxY) / 2) * k;
			paint();
		};
		fitButton().onclick = fit;
		// Fit once the layout has settled a little.
		window.setTimeout(fit, 700);

		/** The graph point under a pointer position, and the page there, if any. */
		const toGraph = (e: MouseEvent) => {
			const rect = canvas.getBoundingClientRect();
			return { x: (e.clientX - rect.left - width / 2 - view.x) / view.k, y: (e.clientY - rect.top - height / 2 - view.y) / view.k };
		};
		const nodeAt = (e: MouseEvent): Node | null => {
			const p = toGraph(e);
			let best: Node | null = null;
			let bestD = Infinity;
			for (const n of nodes) {
				const d = Math.hypot((n.x ?? 0) - p.x, (n.y ?? 0) - p.y);
				if (d < n.r + 4 / view.k && d < bestD) {
					best = n;
					bestD = d;
				}
			}
			return best;
		};

		let drag: { node: Node | null; startX: number; startY: number; viewX: number; viewY: number; moved: boolean } | null = null;
		const onDown = (e: MouseEvent) => {
			const node = nodeAt(e);
			drag = { node, startX: e.clientX, startY: e.clientY, viewX: view.x, viewY: view.y, moved: false };
			if (node) {
				node.fx = node.x;
				node.fy = node.y;
				sim.alphaTarget(0.25).restart();
			}
		};
		const onMove = (e: MouseEvent) => {
			if (!drag) {
				const h = nodeAt(e);
				if (h !== hover) {
					hover = h;
					canvas.style.cursor = hover ? "pointer" : "grab";
					paint();
				}
				return;
			}
			if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 3) drag.moved = true;
			if (drag.node) {
				const p = toGraph(e);
				drag.node.fx = p.x;
				drag.node.fy = p.y;
			} else {
				view.x = drag.viewX + e.clientX - drag.startX;
				view.y = drag.viewY + e.clientY - drag.startY;
				paint();
			}
		};
		const onUp = (e: MouseEvent) => {
			if (!drag) return;
			const { node, moved } = drag;
			drag = null;
			if (node) {
				node.fx = null;
				node.fy = null;
				sim.alphaTarget(0);
				// A click (not a drag) opens the page, as in Quire.
				if (!moved) void this.plugin.openPage(node.file, undefined, e.metaKey || e.ctrlKey);
			}
		};
		const onWheel = (e: WheelEvent) => {
			e.preventDefault();
			const rect = canvas.getBoundingClientRect();
			const mx = e.clientX - rect.left - width / 2;
			const my = e.clientY - rect.top - height / 2;
			const k = Math.min(4, Math.max(0.1, view.k * Math.exp(-e.deltaY * 0.0015)));
			// Zoom about the pointer.
			view.x = mx - ((mx - view.x) * k) / view.k;
			view.y = my - ((my - view.y) * k) / view.k;
			view.k = k;
			paint();
		};
		const onLeave = () => {
			if (hover && !drag) {
				hover = null;
				paint();
			}
		};
		canvas.addEventListener("pointerdown", onDown);
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		canvas.addEventListener("wheel", onWheel, { passive: false });
		canvas.addEventListener("pointerleave", onLeave);
		this.cleanup = () => {
			observer.disconnect();
			canvas.removeEventListener("pointerdown", onDown);
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			canvas.removeEventListener("wheel", onWheel);
			canvas.removeEventListener("pointerleave", onLeave);
		};
	}
}
