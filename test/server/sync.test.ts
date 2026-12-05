// End-to-end sync against a real Quire server. Run with:
//   QUIRE_BIN=/path/to/quire npm run test:server

import { existsSync } from "node:fs";
import { readFile, rm, unlink, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { QuireClient } from "../../src/api/client";
import { LargeDeleteError, SyncEngine } from "../../src/sync/engine";
import { emptyState, type SyncState } from "../../src/sync/state";
import { FolderStore, MemoryBases, signIn, startQuire, tempDir, type QuireServer } from "./harness";

let server: QuireServer;
let client: QuireClient;
let local: FolderStore;
let state: SyncState;
let engine: SyncEngine;

/** Edits a file on disk and bumps its time so the hash cache notices. */
async function edit(path: string, content: string) {
	await writeFile(join(local.root, path), content);
}

beforeAll(async () => {
	server = await startQuire();
	client = await signIn(server.url);
	local = new FolderStore(await tempDir());
	state = emptyState(server.url, "");
	engine = new SyncEngine(client, local, new MemoryBases(), state, async () => {});
});

afterAll(async () => {
	await server?.stop();
	if (local) await rm(local.root, { recursive: true, force: true });
});

describe("sync with a real Quire server", () => {
	it("pulls what's in Quire on the first sync", async () => {
		await client.createSpace("Work");
		await client.saveNote("Work/Plan.md", "# Plan\n\none\ntwo\nthree\n", "");
		const report = await engine.sync({ full: true });
		expect(report.errors).toEqual([]);
		expect(await local.readText("Work/Plan.md")).toBe("# Plan\n\none\ntwo\nthree\n");
		expect(state.spaces).toContain("Work");
	});

	it("pushes a new local page, creating its space", async () => {
		await mkdir(join(local.root, "Home"), { recursive: true });
		await local.writeText("Home/Groceries.md", "- [ ] milk\n");
		const report = await engine.sync();
		expect(report.errors).toEqual([]);
		expect(report.pushed).toContain("Home/Groceries.md");
		expect((await client.note("Home/Groceries.md")).content).toBe("- [ ] milk\n");
	});

	it("merges edits to different lines made on both sides", async () => {
		const remote = await client.note("Work/Plan.md");
		await client.saveNote("Work/Plan.md", remote.content.replace("three", "THREE"), remote.rev);
		await edit("Work/Plan.md", "# Plan\n\nONE\ntwo\nthree\n");
		const report = await engine.sync();
		expect(report.errors).toEqual([]);
		expect(report.merged).toEqual(["Work/Plan.md"]);
		const expected = "# Plan\n\nONE\ntwo\nTHREE\n";
		expect(await local.readText("Work/Plan.md")).toBe(expected);
		expect((await client.note("Work/Plan.md")).content).toBe(expected);
	});

	it("records a conflict for edits to the same line, and settles it", async () => {
		const remote = await client.note("Work/Plan.md");
		await client.saveNote("Work/Plan.md", remote.content.replace("two", "two (quire)"), remote.rev);
		await edit("Work/Plan.md", "# Plan\n\nONE\ntwo (obsidian)\nTHREE\n");
		const report = await engine.sync();
		expect(report.newConflicts).toEqual(["Work/Plan.md"]);
		// Left alone until settled.
		expect(await local.readText("Work/Plan.md")).toContain("two (obsidian)");
		expect((await engine.sync()).newConflicts).toEqual([]);

		await engine.keepLocal("Work/Plan.md");
		expect(state.conflicts).toEqual({});
		expect((await client.note("Work/Plan.md")).content).toContain("two (obsidian)");
		const after = await engine.sync();
		expect(after.pushed.length + after.pulled.length + after.merged.length).toBe(0);
	});

	it("replays a local rename through Quire's move API, keeping sub-pages", async () => {
		await local.writeText("Work/Plan/Q1.md", "Q1 goals\n");
		await engine.sync();
		expect((await client.tree()).notes.map((n) => n.path)).toContain("Work/Plan/Q1.md");

		await local.rename("Work/Plan.md", "Work/Roadmap.md");
		await local.rename("Work/Plan", "Work/Roadmap");
		state.moves.push({ from: "Work/Plan.md", to: "Work/Roadmap.md" }, { from: "Work/Plan", to: "Work/Roadmap" });
		const report = await engine.sync();
		expect(report.errors).toEqual([]);
		expect(report.deletedRemote).toEqual([]);
		const paths = (await client.tree()).notes.map((n) => n.path);
		expect(paths).toContain("Work/Roadmap.md");
		expect(paths).toContain("Work/Roadmap/Q1.md");
		expect(paths).not.toContain("Work/Plan.md");
		expect(state.pages["Work/Roadmap/Q1.md"]).toBeDefined();
		expect(state.moves).toEqual([]);
	});

	it("keeps a page whose sub-pages are still here instead of deleting them in Quire", async () => {
		await unlink(join(local.root, "Work/Roadmap.md"));
		const report = await engine.sync();
		expect(report.kept.map((k) => k.path)).toEqual(["Work/Roadmap.md"]);
		expect(existsSync(join(local.root, "Work/Roadmap.md"))).toBe(true);
		expect((await client.tree()).notes.map((n) => n.path)).toContain("Work/Roadmap/Q1.md");
	});

	it("passes deletes both ways", async () => {
		await unlink(join(local.root, "Home/Groceries.md"));
		let report = await engine.sync();
		expect(report.deletedRemote).toEqual(["Home/Groceries.md"]);
		expect((await client.tree()).notes.map((n) => n.path)).not.toContain("Home/Groceries.md");

		await client.deleteNote("Work/Roadmap/Q1.md");
		report = await engine.sync();
		expect(report.deletedLocal).toEqual(["Work/Roadmap/Q1.md"]);
		expect(existsSync(join(local.root, "Work/Roadmap/Q1.md"))).toBe(false);
		// The emptied sub-page folder is tidied away, as Quire does.
		expect(existsSync(join(local.root, "Work/Roadmap"))).toBe(false);
	});

	it("uploads attachments under Quire's name and downloads new ones", async () => {
		await local.writeBinary("attachments/Pasted image 1.png", new Uint8Array([137, 80, 78, 71, 1, 2, 3]).buffer);
		let report = await engine.sync();
		expect(report.errors).toEqual([]);
		expect(report.attachmentsUp).toBe(1);
		expect(existsSync(join(local.root, "attachments/Pasted-image-1.png"))).toBe(true);
		expect((await client.attachments()).map((a) => a.path)).toContain("attachments/Pasted-image-1.png");

		const up = await client.upload("from-quire.txt", new TextEncoder().encode("hello").buffer);
		await client.saveNote("Work/Roadmap.md", `see [file](${up.path})\n`, "");
		report = await engine.sync();
		expect(report.attachmentsDown).toBe(1);
		expect(await readFile(join(local.root, up.path), "utf8")).toBe("hello");
		// Nothing more to do once both sides agree.
		report = await engine.sync({ full: true });
		expect(report.attachmentsUp + report.attachmentsDown).toBe(0);
	});

	it("refuses a sync that would delete many pages at once", async () => {
		for (let i = 0; i < 12; i++) await local.writeText(`Home/Note ${i}.md`, `note ${i}\n`);
		await engine.sync();
		await rm(join(local.root, "Home"), { recursive: true });
		await expect(engine.sync()).rejects.toBeInstanceOf(LargeDeleteError);
		// Nothing was deleted in Quire.
		expect((await client.tree()).notes.filter((n) => n.path.startsWith("Home/")).length).toBe(12);
		const report = await engine.sync({ allowLargeDelete: true });
		expect(report.deletedRemote.length).toBe(12);
		// The space itself goes too, since its folder was deleted here.
		expect((await client.spaces()).map((s) => s.name)).not.toContain("Home");
	});
	it("keeps a deleted page whose sub-pages were edited in Quire", async () => {
		await local.writeText("Work/Parent.md", "parent\n");
		await local.writeText("Work/Parent/Kid.md", "kid\n");
		await engine.sync();
		const kid = await client.note("Work/Parent/Kid.md");
		await client.saveNote("Work/Parent/Kid.md", "kid, edited in Quire\n", kid.rev);
		await rm(join(local.root, "Work/Parent"), { recursive: true });
		await unlink(join(local.root, "Work/Parent.md"));

		const report = await engine.sync();
		expect(report.kept.map((k) => k.path)).toContain("Work/Parent.md");
		expect(await local.readText("Work/Parent/Kid.md")).toBe("kid, edited in Quire\n");
		const paths = (await client.tree()).notes.map((n) => n.path);
		expect(paths).toContain("Work/Parent.md");
		expect(paths).toContain("Work/Parent/Kid.md");
	});

	it("doesn't send conflict markers to Quire until they're tidied up", async () => {
		await local.writeText("Work/Clash.md", "a\nb\nc\n");
		await engine.sync();
		const remote = await client.note("Work/Clash.md");
		await client.saveNote("Work/Clash.md", "a\nB quire\nc\n", remote.rev);
		await edit("Work/Clash.md", "a\nB obsidian\nc\n");
		expect((await engine.sync()).newConflicts).toEqual(["Work/Clash.md"]);

		await engine.markConflict("Work/Clash.md");
		expect(await local.readText("Work/Clash.md")).toContain("<<<<<<< Obsidian");
		let report = await engine.sync();
		expect(report.pushed).not.toContain("Work/Clash.md");
		expect((await client.note("Work/Clash.md")).content).toBe("a\nB quire\nc\n");

		await edit("Work/Clash.md", "a\nB both\nc\n");
		report = await engine.sync();
		expect(report.pushed).toContain("Work/Clash.md");
		expect((await client.note("Work/Clash.md")).content).toBe("a\nB both\nc\n");
	});

	it("removes the folder of a space deleted in Quire instead of re-creating it", async () => {
		await client.createSpace("Temp");
		await client.saveNote("Temp/Scratch.md", "scratch\n", "");
		await engine.sync();
		expect(existsSync(join(local.root, "Temp/Scratch.md"))).toBe(true);

		await client.deleteSpace("Temp");
		const report = await engine.sync();
		expect(report.deletedLocal).toEqual(["Temp/Scratch.md"]);
		expect(existsSync(join(local.root, "Temp"))).toBe(false);
		await engine.sync();
		expect((await client.spaces()).map((s) => s.name)).not.toContain("Temp");
	});

	it("re-creates a space deleted in Quire when pages in it were edited here", async () => {
		await client.createSpace("Keep");
		await client.saveNote("Keep/Draft.md", "draft\n", "");
		await engine.sync();
		await client.deleteSpace("Keep");
		await edit("Keep/Draft.md", "draft, edited here\n");

		const report = await engine.sync();
		expect(report.errors).toEqual([]);
		expect((await client.note("Keep/Draft.md")).content).toBe("draft, edited here\n");
	});
	it("skips pages whose names Quire's own API refuses, without failing the sync", async () => {
		// A file added straight to Quire's folder can have a name Quire won't serve.
		await mkdir(join(server.notesDir, "Work", "Galaxy: general"), { recursive: true });
		await writeFile(join(server.notesDir, "Work", "Galaxy: general", "Cloud.md"), "stars\n");
		for (let i = 0; i < 30 && !(await client.tree()).notes.some((n) => n.path.includes("Galaxy:")); i++) {
			await new Promise((r) => setTimeout(r, 200));
		}
		const report = await engine.sync();
		expect(report.errors).toEqual([]);
		expect(report.unsyncable).toEqual(["Work/Galaxy: general/Cloud.md"]);
	});
});
