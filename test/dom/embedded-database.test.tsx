// @vitest-environment happy-dom
// A database embedded in a page (![[Budget]]) is Quire's own database
// component, reading and changing the database through the plugin. Here the
// plugin side is LocalTables over in-memory files, as in a vault without a
// Quire server.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DialogsProvider } from "@/components/dialogs";
import { DatabaseView } from "@/components/database/database-view";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useTable } from "@/hooks/use-table";
import { setEditorBridge, type EditorBridge } from "@/lib/api";
import { LocalTables } from "../../src/local-tables";

const SCHEMA = {
	version: 1,
	columns: [
		{ id: "cname", name: "Name", type: "text", width: 240 },
		{ id: "camount", name: "Amount", type: "number", format: "currency", currency: "USD" },
		{ id: "ckind", name: "Category", type: "select", options: [{ name: "Work", color: "blue" }] },
	],
	views: [
		{ id: "v1", name: "Table", type: "table", summaries: { camount: "sum" } },
		{ id: "v2", name: "By category", type: "board", groupBy: "ckind" },
	],
};
const CSV = "_id,_created,Name,Amount,Category\nr1,2026-11-15T00:00:00Z,Laptop,1200,Work\nr2,2026-11-15T00:00:00Z,Software,300,\n";

let files: Map<string, string>;
let container: HTMLElement;

function connect(): { notify: ReturnType<typeof vi.fn> } {
	files = new Map([
		["Work/Budget.csv", CSV],
		["Work/Budget.schema.json", JSON.stringify(SCHEMA, null, 2) + "\n"],
	]);
	const local = new LocalTables({
		read: async (p) => files.get(p) ?? null,
		write: async (p, text) => void files.set(p, text),
		databases: async () => [{ path: "Work/Budget.md", title: "Budget" }],
	});
	const notify = vi.fn(() => ({ hide: () => {} }));
	const b: Partial<EditorBridge> = {
		request: (method, url, body) => local.request(method, url, body) as never,
		notify,
		fileUrl: (p) => p,
		serverUrl: () => null,
	};
	setEditorBridge(b as EditorBridge);
	return { notify };
}

function render(node: React.ReactNode) {
	container = document.createElement("div");
	document.body.appendChild(container);
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	createRoot(container).render(
		<QueryClientProvider client={client}>
			<TooltipProvider>
				<DialogsProvider>{node}</DialogsProvider>
			</TooltipProvider>
		</QueryClientProvider>,
	);
}

afterEach(() => {
	document.body.innerHTML = "";
});

describe("embedded database", () => {
	it("shows Quire's database: its views and its tools", async () => {
		connect();
		render(<DatabaseView path="Work/Budget.md" editable embedded />);
		await vi.waitFor(() => expect(container.querySelector('[role="tab"]')).not.toBeNull());
		expect([...container.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(["Table", "By category"]);
		for (const tool of ["Search rows", "Database actions", "Add a view"]) expect(container.querySelector(`[aria-label="${tool}"]`)).not.toBeNull();
	});

	it("is read-only in Read mode", async () => {
		connect();
		render(<DatabaseView path="Work/Budget.md" editable={false} embedded />);
		await vi.waitFor(() => expect(container.querySelector('[role="tab"]')).not.toBeNull());
		expect(container.querySelector('[aria-label="Add a view"]')).toBeNull();
	});

	it("saves changes made through Quire's table actions to the database's files", async () => {
		connect();
		let actions: ReturnType<typeof useTable> | null = null;
		function Probe() {
			actions = useTable("Work/Budget.md");
			return null;
		}
		render(<Probe />);
		await vi.waitFor(() => expect(actions?.data).toBeDefined());
		await actions!.setCell("r2", "camount", "$1,250.75");
		await actions!.addRows([{ cells: { cname: "Desk", ckind: "Home" } }]);
		const csv = files.get("Work/Budget.csv")!;
		expect(csv).toContain("r2,2026-11-15T00:00:00Z,Software,1250.75,\n");
		expect(csv).toMatch(/\nr[a-z0-9]{8},\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ,Desk,,Home\n$/);
		// A new select value becomes an option, as in Quire.
		expect(files.get("Work/Budget.schema.json")).toContain('"name": "Home"');
	});

	it("shows why a value doesn't fit, and keeps the file as it was", async () => {
		const { notify } = connect();
		let actions: ReturnType<typeof useTable> | null = null;
		function Probe() {
			actions = useTable("Work/Budget.md");
			return null;
		}
		render(<Probe />);
		await vi.waitFor(() => expect(actions?.data).toBeDefined());
		await actions!.setCell("r1", "camount", "lots");
		expect(notify).toHaveBeenCalledWith('Amount: "lots" isn\'t a number', expect.objectContaining({ kind: "error" }));
		expect(files.get("Work/Budget.csv")).toBe(CSV);
	});
});
