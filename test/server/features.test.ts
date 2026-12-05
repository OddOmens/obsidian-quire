// Checks the plugin's calls for Quire's server-side features against a real
// server: page history, trash, share links, space settings and order, the
// calendar and database rows. Run with QUIRE_BIN=… npm run test:server.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { QuireClient } from "../../src/api/client";
import { signIn, startQuire, type QuireServer } from "./harness";

let server: QuireServer;
let client: QuireClient;

beforeAll(async () => {
	server = await startQuire();
	client = await signIn(server.url);
	await client.createSpace("Lab");
});

afterAll(async () => {
	await server?.stop();
});

describe("Quire features used by the plugin", () => {
	it("lists page history and restores a version", async () => {
		const first = await client.saveNote("Lab/Notes.md", "version one\n", "");
		await client.saveNote("Lab/Notes.md", "version two\n", first.rev, true);
		const revisions = await client.history("Lab/Notes.md");
		expect(revisions.length).toBeGreaterThan(0);
		const contents = await Promise.all(revisions.map((r) => client.revision(r.id)));
		const old = contents.find((r) => r.content === "version one\n");
		expect(old).toBeDefined();
		await client.restoreRevision(old!.id);
		expect((await client.note("Lab/Notes.md")).content).toBe("version one\n");
	});

	it("restores a page from the trash", async () => {
		await client.saveNote("Lab/Gone.md", "bye\n", "");
		await client.deleteNote("Lab/Gone.md");
		const { items, retentionDays } = await client.trash();
		expect(retentionDays).toBeGreaterThan(0);
		const item = items.find((i) => i.path.includes("Gone"));
		expect(item).toBeDefined();
		await client.restoreTrash(item!.id);
		expect((await client.note("Lab/Gone.md")).content).toBe("bye\n");
	});

	it("creates, finds and removes a share link", async () => {
		const share = await client.createShare("Lab/Notes.md");
		expect((await client.shares("Lab/Notes.md")).map((s) => s.token)).toEqual([share.token]);
		const res = await fetch(`${server.url}/api/public/${share.token}`);
		expect(res.ok).toBe(true);
		await client.deleteShare(share.token);
		expect(await client.shares("Lab/Notes.md")).toEqual([]);
	});

	it("changes a space's settings and the order of spaces", async () => {
		await client.createSpace("Archive");
		const updated = await client.updateSpace("Lab", { description: "Experiments", color: "#22c55e", icon: "flask-conical" });
		expect(updated).toMatchObject({ description: "Experiments", color: "#22c55e", icon: "flask-conical" });
		const ordered = await client.arrangeSpaces(["Archive", "Lab"]);
		expect(ordered.map((s) => s.name).slice(0, 2)).toEqual(["Archive", "Lab"]);
	});

	it("adds, edits and deletes database rows, and checks values", async () => {
		const res = await fetch(`${server.url}/api/tables`, {
			method: "POST",
			headers: { Authorization: `Bearer ${(client as unknown as { token: () => string }).token()}`, "Content-Type": "application/json" },
			body: JSON.stringify({ parent: "Lab", title: "Costs", template: "budget" }),
		});
		expect(res.ok).toBe(true);
		const path = "Lab/Costs.md";
		let table = await client.table(path);
		const amount = table.schema.columns.find((c) => c.name === "Amount")!.id;
		const name = table.schema.columns.find((c) => c.name === "Name")!.id;

		await client.addRow(path, { [name]: "Paint", [amount]: "$1,200" });
		table = await client.table(path);
		const row = table.rows.find((r) => r.cells[name] === "Paint")!;
		expect(row.cells[amount]).toBe("1200");

		await client.updateRow(path, row.id, { [amount]: "35" });
		table = await client.table(path);
		expect(table.rows.find((r) => r.id === row.id)!.cells[amount]).toBe("35");

		await expect(client.updateRow(path, row.id, { [amount]: "not a number" })).rejects.toMatchObject({ status: 400 });

		await client.deleteRows(path, [row.id]);
		expect((await client.table(path)).rows.find((r) => r.id === row.id)).toBeUndefined();
	});

	it("lists dated lines on the calendar", async () => {
		await client.saveNote("Lab/Plan.md", "- [ ] Order parts @2026-11-20\n", "");
		const events = await client.calendar("2026-11-01", "2026-11-30");
		const event = events.find((e) => e.path === "Lab/Plan.md");
		expect(event).toMatchObject({ start: "2026-11-20", kind: "task" });
	});

	it("reports what looks like a secret when a page is saved", async () => {
		const note = await client.saveNote("Lab/Keys.md", "DB_PASSWORD=Xk9mP2vL7qR4wT8z\n", "");
		expect(note.warnings?.length ?? 0).toBeGreaterThan(0);
	});
});
