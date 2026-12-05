// End-to-end sync of Quire's settings (space order and headings, space
// colours and icons, page order) with a real Quire server. Run with:
//   QUIRE_BIN=/path/to/quire npm run test:server

import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { QuireClient } from "../../src/api/client";
import { SyncEngine, type SyncReport } from "../../src/sync/engine";
import { emptyState, type SyncState } from "../../src/sync/state";
import { FolderStore, MemoryBases, signIn, startQuire, tempDir, type QuireServer } from "./harness";

let server: QuireServer;
let client: QuireClient;
let local: FolderStore;
let state: SyncState;
let engine: SyncEngine;

const readLocalJson = async (path: string) => JSON.parse(await readFile(join(local.root, path), "utf8"));
const writeLocalJson = (path: string, data: unknown) => writeFile(join(local.root, path), JSON.stringify(data, null, 2) + "\n");

/** Nothing sent or received for settings, pages or attachments. */
function expectQuiet(report: SyncReport) {
	expect(report.errors).toEqual([]);
	expect(report.metaOverridden).toEqual([]);
	expect([...report.pushed, ...report.pulled, ...report.merged]).toEqual([]);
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

describe("syncing Quire's settings", () => {
	it("copies Quire's headings, space settings and page order into the vault, so local-only mode keeps them", async () => {
		for (const name of ["Animals", "Plants", "Work"]) await client.createSpace(name);
		await client.saveNote("Work/B.md", "b\n", "");
		await client.saveNote("Work/A.md", "a\n", "");
		await client.arrangeSpaces(["Work", "Plants", "Animals"], [{ name: "Knowledge", spaces: ["Plants", "Animals"] }]);
		await client.updateSpace("Work", { color: "#fa5252", icon: "briefcase", description: "Day job" });
		await client.reorder("Work/B.md", "Work", "Work/A.md");

		const report = await engine.sync({ full: true });
		expect(report.errors).toEqual([]);
		expect(await readLocalJson(".sections.json")).toEqual([{ name: "Knowledge", spaces: ["Plants", "Animals"] }]);
		// Every space as Quire lists them (a new Quire server also makes a "Personal" space).
		expect(await readLocalJson(".order.json")).toEqual((await client.spaces()).map((s) => s.name));
		expect(await readLocalJson("Work/.space.json")).toEqual({ description: "Day job", color: "#fa5252", icon: "briefcase" });
		expect(await readLocalJson("Work/.order.json")).toEqual(["B", "A"]);
		// Spaces at Quire's defaults get no file, as in Quire.
		expect(existsSync(join(local.root, "Animals/.space.json"))).toBe(false);
	});

	it("changes nothing on the next sync", async () => {
		expectQuiet(await engine.sync({ full: true }));
		expectQuiet(await engine.sync());
	});

	it("sends headings and space settings changed here (in local-only mode or offline) to Quire", async () => {
		await writeLocalJson(".sections.json", [{ name: "Knowledge", spaces: ["Animals"] }, { name: "Garden", spaces: ["Plants"] }]);
		await writeLocalJson(".order.json", ["Work", "Animals", "Plants"]);
		await writeLocalJson("Animals/.space.json", { description: "", color: "#12b886", icon: "paw-print" });

		const report = await engine.sync();
		expect(report.errors).toEqual([]);
		expect(await client.sections()).toEqual([
			{ name: "Knowledge", spaces: ["Animals"] },
			{ name: "Garden", spaces: ["Plants"] },
		]);
		const animals = (await client.spaces()).find((s) => s.name === "Animals")!;
		expect(animals.color).toBe("#12b886");
		expect(animals.icon).toBe("paw-print");
		expectQuiet(await engine.sync());
	});

	it("sends a page order changed here to Quire", async () => {
		await writeLocalJson("Work/.order.json", ["A", "B"]);
		state.metaDirty.push("order:Work");
		expect((await engine.sync()).errors).toEqual([]);
		expect((await client.tree()).order?.["Work"]).toEqual(["A", "B"]);
		expectQuiet(await engine.sync());
	});

	it("keeps Quire's version of a setting changed on both sides, and says so", async () => {
		await writeLocalJson("Work/.space.json", { description: "Changed here", color: "#fa5252", icon: "briefcase" });
		await client.updateSpace("Work", { description: "Changed in Quire" });
		const report = await engine.sync();
		expect(report.metaOverridden).toEqual(['Settings of the space "Work"']);
		expect((await readLocalJson("Work/.space.json")).description).toBe("Changed in Quire");
	});

	it("removes headings here when they're removed in Quire", async () => {
		await client.arrangeSpaces(["Animals", "Plants", "Work"], []);
		expect((await engine.sync()).errors).toEqual([]);
		expect(existsSync(join(local.root, ".sections.json"))).toBe(false);
		expect(await client.sections()).toEqual([]);
	});

	it("still tidies away a sub-page folder that holds only its page order", async () => {
		await client.saveNote("Work/A/One.md", "1\n", "");
		await client.saveNote("Work/A/Two.md", "2\n", "");
		await client.reorder("Work/A/Two.md", "Work/A", "Work/A/One.md");
		await engine.sync();
		expect(existsSync(join(local.root, "Work/A/.order.json"))).toBe(true);

		await client.deleteNote("Work/A/One.md");
		await client.deleteNote("Work/A/Two.md");
		expect((await engine.sync()).errors).toEqual([]);
		expect(existsSync(join(local.root, "Work/A"))).toBe(false);
	});
});
