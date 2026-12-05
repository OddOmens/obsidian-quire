// @vitest-environment happy-dom
// Quire's block editor as an Obsidian view: opening a page, editing it, and
// what gets saved.

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installDomHelpers } from "./obsidian-stub";
import { QuireBlockView } from "../../src/editor/block-view";
import { LocalTables } from "../../src/local-tables";
import { PathMap } from "../../src/paths";
import { setEditorBridge, type EditorBridge } from "@/lib/api";

// As in Quire's own tests: DOMPurify can't read element names under happy-dom.
vi.mock("dompurify", () => ({ default: { sanitize: (html: string) => html } }));

beforeAll(() => installDomHelpers());

function openPage(content: string, settings: Record<string, unknown> = {}) {
	const openAsMarkdown = vi.fn(async () => {});
	// Renaming moves the file; the view hears about it through onRename, as in Obsidian.
	const movePage = vi.fn(async (_node: unknown, newBase: string) => {
		const file = { path: `${newBase}.md`, basename: newBase.split("/").pop()!, stat: { ctime: 0, mtime: 0, size: content.length } };
		await view.onRename(file as never);
	});
	const plugin = {
		settings: { openInReadMode: false, ...settings },
		paths: new PathMap(""),
		backend: { remote: false },
		pages: { baseOf: (f: { path: string }) => f.path.replace(/\.md$/, ""), subFolder: () => null, isDatabase: () => false, movePage },
		openAsMarkdown,
	};
	const app = { vault: { getMarkdownFiles: () => [], adapter: { getResourcePath: (p: string) => `app://local/${p}` } }, workspace: {} };
	const view = new QuireBlockView({ app } as never, plugin as never);
	(view as unknown as { app: unknown }).app = app;
	(view as unknown as { file: unknown }).file = { path: "Work/Plan.md", basename: "Plan", stat: { ctime: 0, mtime: 0, size: content.length } };
	document.body.appendChild(view.containerEl);
	view.setViewData(content, true);
	return { view, openAsMarkdown, movePage, el: view.contentEl };
}

afterEach(() => {
	document.body.innerHTML = "";
});

describe("block editor view", () => {
	it("shows a page's blocks and saves edits as the Markdown Quire writes", async () => {
		const page = "---\ntags: [plans]\n---\n# Plan\n\n- [ ] Order parts @2026-11-20\n\n> [!tip] Remember\n> Measure twice\n";
		const { view, el } = openPage(page);
		await vi.waitFor(() => expect(el.querySelector(".ProseMirror")).not.toBeNull());
		const editor = el.querySelector(".ProseMirror")!;
		expect(editor.querySelector("h1")?.textContent).toBe("Plan");
		expect(editor.textContent).toContain("Order parts");
		expect(editor.getAttribute("contenteditable")).toBe("true");

		// Untouched, the page comes back exactly as it was, front matter included.
		expect(view.getViewData()).toBe(page);

		// An edit is saved through Obsidian, keeping the front matter.
		const h1 = editor.querySelector("h1")!;
		h1.textContent = "Plan for spring";
		h1.dispatchEvent(new Event("input", { bubbles: true }));
		await vi.waitFor(() => expect((view as unknown as { saves: number }).saves).toBeGreaterThan(0));
		expect(view.getViewData().startsWith("---\ntags: [plans]\n---\n# Plan for spring")).toBe(true);
	});

	it("opens in Read mode when pages open that way", async () => {
		const { el } = openPage("Some text\n", { openInReadMode: true });
		await vi.waitFor(() => expect(el.querySelector(".ProseMirror")).not.toBeNull());
		expect(el.querySelector(".ProseMirror")!.getAttribute("contenteditable")).toBe("false");
	});

	it("shows the page's title above its blocks, as Quire does", async () => {
		const { el } = openPage("Some text\n", { openInReadMode: true });
		await vi.waitFor(() => expect(el.querySelector(".quire-page-title")).not.toBeNull());
		const title = el.querySelector(".quire-page-title")!;
		expect(title.tagName).toBe("H1");
		expect(title.textContent).toBe("Plan");
		// The title comes before the editor, inside Quire's page column.
		expect(title.nextElementSibling?.classList.contains("page-content")).toBe(true);
		expect(el.querySelector("article")!.className).toContain("max-w-[52rem]");
	});

	it("renames the page from its title while editing", async () => {
		const { el, movePage } = openPage("Some text\n");
		await vi.waitFor(() => expect(el.querySelector("textarea.quire-page-title")).not.toBeNull());
		const title = el.querySelector<HTMLTextAreaElement>("textarea.quire-page-title")!;
		expect(title.value).toBe("Plan");

		// Typing a name that Quire can't store (a slash) gives the cleaned-up name.
		const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
		setValue.call(title, "Spring / summer plan");
		title.dispatchEvent(new Event("input", { bubbles: true }));
		title.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
		await vi.waitFor(() => expect(movePage).toHaveBeenCalled());
		expect(movePage.mock.calls[0][1]).toBe("Work/Spring - summer plan");
		await vi.waitFor(() => expect(el.querySelector<HTMLTextAreaElement>("textarea.quire-page-title")!.value).toBe("Spring - summer plan"));
	});

	it("uses the whole pane for pages marked full width", async () => {
		const { el } = openPage("---\nwidth: full\n---\nWide text\n");
		await vi.waitFor(() => expect(el.querySelector("article")).not.toBeNull());
		expect(el.querySelector("article")!.className).toContain("max-w-none");
	});

	it("shows a database page's rows below its text, in Quire's database", async () => {
		// The page's database, as files in a vault without a Quire server.
		const schema = { version: 1, columns: [{ id: "cname", name: "Name", type: "text" }], views: [{ id: "v1", name: "Table", type: "table" }] };
		const files = new Map([
			["Work/Plan.csv", "_id,_created,Name\nr1,2026-11-15T00:00:00Z,Laptop\n"],
			["Work/Plan.schema.json", JSON.stringify(schema)],
		]);
		const local = new LocalTables({ read: async (p) => files.get(p) ?? null, write: async (p, text) => void files.set(p, text), databases: async () => [] });
		const bridge: Partial<EditorBridge> = { request: (method, url, body) => local.request(method, url, body) as never, notify: () => ({ hide: () => {} }), fileUrl: (p) => p, serverUrl: () => null };
		setEditorBridge(bridge as EditorBridge);

		const { el } = openPage("---\ndatabase: true\n---\nWhat we spend.\n");
		await vi.waitFor(() => expect(el.querySelector('[role="tab"]')).not.toBeNull());
		// The text comes first, as a short description, then the database with its tools.
		const text = el.querySelector(".page-content")!;
		expect(text.classList.contains("compact")).toBe(true);
		expect(text.textContent).toContain("What we spend.");
		expect(text.compareDocumentPosition(el.querySelector('[role="tab"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(el.querySelector('[aria-label="Add a view"]')).not.toBeNull();
		// Databases use the whole pane, as in Quire.
		expect(el.querySelector("article")!.className).toContain("max-w-none");
	});

	it("keeps a database narrow when it says so", async () => {
		const { el } = openPage("---\ndatabase: true\nwidth: narrow\n---\n");
		await vi.waitFor(() => expect(el.querySelector("article")).not.toBeNull());
		expect(el.querySelector("article")!.className).toContain("max-w-[52rem]");
	});

	it("sends pages it can't represent to the Markdown editor", () => {
		const { openAsMarkdown } = openPage("Text with a footnote[^1]\n\n[^1]: The note.\n");
		expect(openAsMarkdown).toHaveBeenCalled();
	});
});
