// A page in Quire's block editor, drawn inside a copy of Obsidian's page
// structure with Obsidian's own stylesheet, to check the editor's styling
// without opening Obsidian. Built by build.mjs; see dev/README.md.
//
// The page comes from sample/ (a small Quire space with attachments).
// Embedded pages are read from sample/; databases are read and changed with
// the plugin's LocalTables, as in a vault without a server; formula values
// and bookmark cards come from answers saved from a test server (sample/api/).
//
// Query options: ?page=Work/Meeting notes.md (Work/Budget.md is a database
// page), ?theme=light, ?mode=read, ?width=full or narrow, ?empty=1.

import { createRoot } from "react-dom/client";
import { splitFrontmatter } from "@/lib/markdown";
import { Resolver } from "@/lib/notes";
import { setEditorBridge, type NoteMeta } from "@/lib/api";
import { LocalTables } from "../../src/local-tables";
import { BlockPage } from "../../src/editor/block-page";

const params = new URLSearchParams(location.search);
document.body.classList.add(params.get("theme") === "light" ? "theme-light" : "theme-dark");
const pagePath = params.get("page") ?? "Work/All blocks.md";

/** The sample space's pages, as the plugin lists them for the editor. */
const pages: NoteMeta[] = ["Work/All blocks.md", "Work/Meeting notes.md", "Work/Budget.md"].map((path) => ({
	kind: path === "Work/Budget.md" ? ("database" as const) : undefined,
	path,
	title: path.slice(path.lastIndexOf("/") + 1, -3),
	folder: "Work",
	mtime: 0,
	size: 0,
	rev: "",
	words: 0,
	excerpt: "",
	tags: [],
}));

const sampleUrl = (path: string) => `sample/${path.split("/").map(encodeURIComponent).join("/")}`;
const fetchJson = async <T,>(path: string): Promise<T> => (await fetch(sampleUrl(path))).json() as Promise<T>;

/**
 * The sample space's files, in memory: databases are read from sample/ and
 * changed here, through the plugin's own LocalTables (as in a vault without
 * a Quire server). Reloading the page starts again.
 */
const files = new Map<string, string>();
const local = new LocalTables({
	read: async (path) => {
		if (!files.has(path)) {
			const res = await fetch(sampleUrl(path));
			if (!res.ok) return null;
			files.set(path, await res.text());
		}
		return files.get(path) ?? null;
	},
	write: async (path, text) => void files.set(path, text),
	databases: async () => pages.filter((p) => p.kind === "database").map((p) => ({ path: p.path, title: p.title })),
});
(window as unknown as { files: Map<string, string> }).files = files;

/** Quire-like toasts for the preview, bottom right. */
function notify(message: string, options: { kind: string; action?: { label: string; onClick: () => void } }) {
	const box = document.createElement("div");
	box.className = "notice";
	box.textContent = message;
	if (options.action) {
		const button = document.createElement("button");
		button.textContent = options.action.label;
		button.onclick = () => (options.action!.onClick(), box.remove());
		box.append(" ", button);
	}
	(document.querySelector(".notice-container") ?? document.body).append(box);
	window.setTimeout(() => box.remove(), 5000);
	return { hide: () => box.remove() };
}

setEditorBridge({
	note: async (path) => {
		const res = await fetch(sampleUrl(path));
		if (!res.ok) throw new Error(`There's no page at ${path}.`);
		const meta = pages.find((p) => p.path === path) ?? { ...pages[0], path, title: path };
		return { ...meta, content: await res.text(), backlinks: [], outgoing: [] };
	},
	evalFormulas: () => fetchJson("api/formulas.json"),
	openDatabase: (path) => console.log("open database", path),
	request: async (method, url, body) => (await local.request(method, url, body)) as never,
	upload: async (file) => ({ path: `attachments/${file.name}`, kind: "file", name: file.name }),
	fileUrl: sampleUrl,
	serverUrl: () => null,
	openLink: (target) => console.log("open", target),
	notify,
	exportTable: (path) => console.log("export", path),
});

async function main() {
	const [frontmatter, markdown] = params.get("empty") ? ["", ""] : splitFrontmatter(await (await fetch(sampleUrl(pagePath))).text());
	// As the Obsidian view decides it: databases use the whole pane unless set narrow.
	const database = /^database:\s*true\s*$/m.test(frontmatter) ? pagePath : undefined;
	const width = params.get("width");
	let title = pagePath.slice(pagePath.lastIndexOf("/") + 1, -3);
	const root = createRoot(document.querySelector(".view-content")!);
	const render = () =>
		root.render(
			<BlockPage
				title={title}
				markdown={markdown}
				editable={params.get("mode") !== "read"}
				fullWidth={width === "full" || (!!database && width !== "narrow")}
				database={database}
				env={{
					path: pagePath,
					pages,
					resolver: new Resolver(pages),
					linkMode: "app",
					fileUrl: sampleUrl,
					openLink: (target) => console.log("open", target),
					openTag: (tag) => console.log("tag", tag),
					upload: async () => undefined,
					createChild: async () => undefined,
					linkPreview: async (url) => (url.startsWith("https://example.com") ? fetchJson("api/link-preview.json") : undefined),
				}}
				onChange={(md) => ((window as unknown as { markdown: string }).markdown = md)}
				onRename={async (next) => {
					title = next;
					render();
					return true;
				}}
			/>,
		);
	render();
}

void main();
