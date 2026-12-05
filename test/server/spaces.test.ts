// End-to-end tests for moving pages between spaces and deleting spaces,
// against a real Quire server. Run with:
//   QUIRE_BIN=/path/to/quire npm run test:server

import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { QuireClient } from "../../src/api/client";
import { SyncEngine } from "../../src/sync/engine";
import { emptyState, type SyncState } from "../../src/sync/state";
import { FolderStore, MemoryBases, signIn, startQuire, tempDir, type QuireServer } from "./harness";

let server: QuireServer;
let client: QuireClient;
let local: FolderStore;
let state: SyncState;
let engine: SyncEngine;

const remotePaths = async () => (await client.tree()).notes.map((n) => n.path);
const remoteSpaces = async () => (await client.spaces()).map((s) => s.name);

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

describe("moving pages between spaces and deleting spaces", () => {
	it("moves a page into a space made here since the last sync, keeping its history", async () => {
		await client.createSpace("Work");
		await client.saveNote("Work/Plan.md", "first\n", "");
		await engine.sync({ full: true });

		// A new space folder, and a page moved into it, both before the next sync.
		await mkdir(join(local.root, "Archive"), { recursive: true });
		await local.rename("Work/Plan.md", "Archive/Plan.md");
		state.moves.push({ from: "Work/Plan.md", to: "Archive/Plan.md" });

		const report = await engine.sync();
		expect(report.errors).toEqual([]);
		// Moved through Quire's move API rather than deleted and re-created.
		expect(report.deletedRemote).toEqual([]);
		expect(report.pushed).toEqual([]);
		expect(await remotePaths()).toContain("Archive/Plan.md");
		expect(await remotePaths()).not.toContain("Work/Plan.md");
		expect(await remoteSpaces()).toContain("Archive");
	});

	it("deletes a space after its pages were moved to another space, without deleting the pages", async () => {
		await client.createSpace("Old");
		await client.saveNote("Old/Notes.md", "notes\n", "");
		await client.saveNote("Old/Notes/Child.md", "child\n", "");
		await engine.sync();

		// What "Delete space, move its pages to Unorganized" does on this device.
		await mkdir(join(local.root, "Unorganized"), { recursive: true });
		await local.rename("Old/Notes.md", "Unorganized/Notes.md");
		await local.rename("Old/Notes", "Unorganized/Notes");
		state.moves.push({ from: "Old/Notes.md", to: "Unorganized/Notes.md" }, { from: "Old/Notes", to: "Unorganized/Notes" });
		await local.trash("Old");

		const report = await engine.sync();
		expect(report.errors).toEqual([]);
		expect(report.deletedRemote).toEqual([]);
		const paths = await remotePaths();
		expect(paths).toContain("Unorganized/Notes.md");
		expect(paths).toContain("Unorganized/Notes/Child.md");
		expect(paths.some((p) => p.startsWith("Old/"))).toBe(false);
		expect(await remoteSpaces()).not.toContain("Old");
		expect(state.pages["Unorganized/Notes/Child.md"]).toBeDefined();
	});

	it("deletes a whole space in Quire and here without bringing anything back", async () => {
		await client.createSpace("Scratch");
		await client.saveNote("Scratch/A.md", "a\n", "");
		await client.saveNote("Scratch/B.md", "b\n", "");
		await engine.sync();

		// What "Delete space and its pages" does when Quire can be reached.
		await client.deleteSpace("Scratch");
		await local.trash("Scratch");

		const report = await engine.sync();
		expect(report.errors).toEqual([]);
		expect(report.kept).toEqual([]);
		expect(await remoteSpaces()).not.toContain("Scratch");
		expect(existsSync(join(local.root, "Scratch"))).toBe(false);
		expect(Object.keys(state.pages).some((p) => p.startsWith("Scratch/"))).toBe(false);
	});

	it("deletes a whole space removed here while Quire was out of reach, on the next sync", async () => {
		await client.createSpace("Offline");
		await client.saveNote("Offline/A.md", "a\n", "");
		await engine.sync();

		await local.trash("Offline");

		const report = await engine.sync();
		expect(report.errors).toEqual([]);
		expect(report.deletedRemote).toEqual(["Offline/A.md"]);
		expect(await remoteSpaces()).not.toContain("Offline");
	});
});
