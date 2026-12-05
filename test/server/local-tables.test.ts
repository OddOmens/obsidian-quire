// The plugin's local database store (src/local-tables.ts) must write a
// database's files the way Quire's server does, so a vault edited without a
// server reads back the same in Quire. Each step here makes the same change
// through a real Quire server and through LocalTables (on copies of the
// server's files), then compares the two databases.
// Run with QUIRE_BIN=… npm run test:server.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { QuireClient } from "../../src/api/client";
import { LocalTables, readCsv } from "../../src/local-tables";
import type { Schema, TableData } from "@/lib/api";
import { signIn, startQuire, type QuireServer } from "./harness";

let server: QuireServer;
let client: QuireClient;
let page = "";
let local: LocalTables;
/** The local side's files, by Quire path. */
const files = new Map<string, string>();

const url = (action = "") => `/api/tables/${page.split("/").map(encodeURIComponent).join("/")}${action ? `/${action}` : ""}`;

/** Makes one change on both sides and returns both answers. */
async function both(method: string, action: string, body?: unknown): Promise<[TableData, TableData]> {
	const remote = await client.request<TableData>(method, url(action), body);
	const mine = (await local.request(method, url(action), body)) as TableData;
	return [remote, mine];
}

/** The server's files for the database, as written. */
async function serverFiles(): Promise<{ csv: string; schema: string }> {
	const base = join(server.notesDir, page.replace(/\.md$/, ""));
	return { csv: await readFile(`${base}.csv`, "utf8"), schema: await readFile(`${base}.schema.json`, "utf8") };
}

/** The rows as stored, without ids and creation times (which are random and timed on each side). */
function storedRows(csv: string): string[][] {
	return readCsv(csv).map((r) => r.slice(2));
}

/** Compares the files both sides wrote: the same columns, options, views and stored rows. */
async function expectSameFiles(): Promise<void> {
	const remote = await serverFiles();
	const base = page.replace(/\.md$/, "");
	const mineCsv = files.get(`${base}.csv`) ?? "";
	const mineSchema = JSON.parse(files.get(`${base}.schema.json`) ?? "{}") as Schema;
	const theirSchema = JSON.parse(remote.schema) as Schema;
	expect(storedRows(mineCsv)).toEqual(storedRows(remote.csv));
	// Byte for byte, once each row's random id and creation time are set aside: same quoting, same line endings.
	const blankIds = (csv: string) => csv.replace(/^r[a-z0-9]{8},\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ,/gm, "ID,CREATED,");
	expect(blankIds(mineCsv)).toBe(blankIds(remote.csv));
	expect(readCsv(mineCsv)[0]).toEqual(readCsv(remote.csv)[0]);
	const columns = (s: Schema) => s.columns.map((c) => ({ id: c.id, name: c.name, type: c.type, options: c.options, format: c.format, formula: c.formula }));
	expect(columns(mineSchema)).toEqual(columns(theirSchema));
	expect(mineSchema.views.map((v) => ({ ...v }))).toEqual(theirSchema.views.map((v) => ({ ...v })));
}

/** A row's id on each side, by its name (ids are made separately on each side). */
function idsByName(data: TableData): Map<string, string> {
	const primary = data.schema.columns[0].id;
	return new Map(data.rows.map((r) => [r.cells[primary] ?? "", r.id]));
}

beforeAll(async () => {
	server = await startQuire();
	client = await signIn(server.url);
	await client.createSpace("Lab");
	const note = await client.request<{ path: string }>("POST", "/api/tables", { parent: "Lab", title: "Budget", template: "" });
	page = note.path;
	const start = await serverFiles();
	const base = page.replace(/\.md$/, "");
	files.set(`${base}.csv`, start.csv);
	files.set(`${base}.schema.json`, start.schema);
	local = new LocalTables({
		read: async (p) => files.get(p) ?? null,
		write: async (p, text) => void files.set(p, text),
		databases: async () => [{ path: page, title: "Budget" }],
	});
});

afterAll(async () => {
	await server?.stop();
});

describe("local databases match Quire's server", () => {
	let schema: Schema;

	it("reads the same database", async () => {
		const remote = await client.request<TableData>("GET", url());
		const mine = (await local.request("GET", url())) as TableData;
		expect(mine.schema).toEqual(remote.schema);
		expect(mine.rows).toEqual(remote.rows);
		schema = remote.schema;
	});

	it("adds columns of every kind", async () => {
		schema = {
			...schema,
			columns: [
				...schema.columns,
				{ id: "camount", name: "Amount", type: "number", format: "currency", currency: "USD" },
				{ id: "cshare", name: "Share", type: "number", format: "percent" },
				{ id: "ckind", name: "Category", type: "select", options: [{ name: "Work", color: "blue" }] },
				{ id: "ctags", name: "Tags", type: "multi" },
				{ id: "cpaid", name: "Paid", type: "checkbox" },
				{ id: "cdue", name: "Due", type: "date" },
				{ id: "clink", name: "Link", type: "url" },
				{ id: "cmail", name: "Email", type: "email" },
				{ id: "cphone", name: "Phone", type: "phone" },
				{ id: "cnotes", name: "Notes", type: "text" },
			],
		};
		await both("PUT", "schema", { schema, baseRev: "" });
		await expectSameFiles();
	});

	it("stores typed values the same way", async () => {
		const name = schema.columns[0].id;
		await both("POST", "rows", {
			rows: [
				{
					cells: {
						[name]: "Laptop",
						camount: "$1,200.50",
						cshare: "15",
						ckind: "work",
						ctags: "new, Office, new",
						cpaid: "yes",
						cdue: "Nov 20, 2026",
						clink: "example.com/x",
						cmail: "a@example.com",
						cphone: "+1 (555) 010-0100",
						cnotes: 'Says "hi", then\nleaves',
					},
				},
				{ cells: { [name]: "Desk, oak", camount: "(300)", cshare: "12.5%", ckind: "Home", cpaid: "no", cdue: "11/21/2026 3:30 PM", cnotes: "  padded" } },
			],
			before: "",
		});
		await both("POST", "rows", { rows: [{ cells: { [name]: "Chair", cdue: "2026/12/01", camount: "1e3" } }], before: "" });
		await expectSameFiles();
	});

	it("changes and clears cells", async () => {
		const [remote, mine] = await both("GET", "");
		const name = schema.columns[0].id;
		const theirs = idsByName(remote);
		const ours = idsByName(mine);
		const change = (ids: Map<string, string>) => ({
			rows: [
				{ id: ids.get("Laptop"), cells: { camount: "99", cpaid: "", ckind: "Brand new" } },
				{ id: ids.get("Chair"), cells: { [name]: "Chair (blue)", cnotes: "" } },
			],
		});
		await client.request("PATCH", url("rows"), change(theirs));
		await local.request("PATCH", url("rows"), change(ours));
		await expectSameFiles();
	});

	it("refuses a value that doesn't fit, with the same message", async () => {
		const [remote, mine] = await both("GET", "");
		const theirs = idsByName(remote).get("Laptop");
		const ours = idsByName(mine).get("Laptop");
		const message = async (call: Promise<unknown>) => call.then(() => "", (e: Error) => e.message);
		const remoteError = await message(client.request("PATCH", url("rows"), { rows: [{ id: theirs, cells: { camount: "lots" } }] }));
		const localError = await message(local.request("PATCH", url("rows"), { rows: [{ id: ours, cells: { camount: "lots" } }] }));
		expect(remoteError).not.toBe("");
		expect(localError).toBe(remoteError.charAt(0).toUpperCase() + remoteError.slice(1));
		await expectSameFiles();
	});

	it("moves and deletes rows", async () => {
		const [remote, mine] = await both("GET", "");
		const theirs = idsByName(remote);
		const ours = idsByName(mine);
		await client.request("POST", url("rows/move"), { ids: [theirs.get("Chair (blue)")], before: theirs.get("Laptop") });
		await local.request("POST", url("rows/move"), { ids: [ours.get("Chair (blue)")], before: ours.get("Laptop") });
		await client.request("POST", url("rows/delete"), { ids: [theirs.get("Desk, oak")] });
		await local.request("POST", url("rows/delete"), { ids: [ours.get("Desk, oak")] });
		await expectSameFiles();
	});

	it("converts values when a column changes type, and renames columns", async () => {
		const [remote] = await both("GET", "");
		const retyped = (s: Schema): Schema => ({
			...s,
			columns: s.columns.map((c) =>
				c.id === "ckind" ? { ...c, type: "multi" } : c.id === "camount" ? { ...c, type: "text" } : c.id === "cdue" ? { ...c, name: "Due date" } : c.id === "cphone" ? { ...c, type: "number" } : c,
			),
		});
		await both("PUT", "schema", { schema: retyped(remote.schema), baseRev: "" });
		await expectSameFiles();
		// And back: values that fit come back; nothing is lost by trying a type.
		const [again] = await both("GET", "");
		const back: Schema = { ...again.schema, columns: again.schema.columns.map((c) => (c.id === "camount" ? { ...c, type: "number", format: "currency" } : c)) };
		await both("PUT", "schema", { schema: back, baseRev: "" });
		await expectSameFiles();
	});

	it("drops removed columns and the view settings that named them", async () => {
		const [remote] = await both("GET", "");
		const views = remote.schema.views.map((v) => ({ ...v, summaries: { camount: "sum", cnotes: "count" }, sorts: [{ column: "cnotes" }], hidden: ["cnotes"] }));
		await both("PUT", "schema", { schema: { ...remote.schema, views }, baseRev: "" });
		const [withViews] = await both("GET", "");
		await both("PUT", "schema", { schema: { ...withViews.schema, columns: withViews.schema.columns.filter((c) => c.id !== "cnotes") }, baseRev: "" });
		await expectSameFiles();
	});
});
