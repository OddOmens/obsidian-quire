// Test helpers: start a real Quire server in a temporary folder, and a
// LocalStore backed by a plain folder standing in for the Obsidian vault.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { QuireClient, type Transport } from "../../src/api/client";
import { isSyncablePage, isValidName, ATTACHMENTS_DIR } from "../../src/paths";
import type { BaseStore, LocalFileInfo, LocalStore } from "../../src/sync/local";

export const PASSWORD = "test-password-123";

/** Node's fetch as a Transport. Like Obsidian's requestUrl, it sends no Origin header. */
export const fetchTransport: Transport = async (req) => {
	const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body });
	const buf = await res.arrayBuffer();
	return { status: res.status, text: new TextDecoder().decode(buf), arrayBuffer: buf };
};

async function freePort(): Promise<number> {
	return new Promise((resolve) => {
		const srv = createServer();
		srv.listen(0, "127.0.0.1", () => {
			const port = (srv.address() as { port: number }).port;
			srv.close(() => resolve(port));
		});
	});
}

export interface QuireServer {
	url: string;
	notesDir: string;
	stop(): Promise<void>;
}

/** Starts the Quire binary named by QUIRE_BIN with an empty vault. */
export async function startQuire(): Promise<QuireServer> {
	const bin = process.env.QUIRE_BIN;
	if (!bin) throw new Error("Set QUIRE_BIN to a built Quire server binary (go build ./cmd/quire).");
	const dir = await mkdtemp(join(tmpdir(), "quire-test-"));
	const notesDir = join(dir, "notes");
	await mkdir(notesDir);
	const port = await freePort();
	const child: ChildProcess = spawn(bin, [], {
		env: {
			...process.env,
			QUIRE_NOTES_DIR: notesDir,
			QUIRE_DATA_DIR: join(dir, "data"),
			QUIRE_LISTEN: `127.0.0.1:${port}`,
			QUIRE_PASSWORD: PASSWORD,
			QUIRE_SCAN_INTERVAL: "1s",
		},
		stdio: "ignore",
	});
	const url = `http://127.0.0.1:${port}`;
	for (let i = 0; i < 100; i++) {
		try {
			if ((await fetch(url + "/api/health")).ok) break;
		} catch {
			// not up yet
		}
		await new Promise((r) => setTimeout(r, 100));
	}
	return {
		url,
		notesDir,
		stop: async () => {
			child.kill();
			await rm(dir, { recursive: true, force: true });
		},
	};
}

/** A signed-in client for the server. */
export async function signIn(url: string, clientId = "test-client"): Promise<QuireClient> {
	let token: string | null = null;
	const client = new QuireClient(fetchTransport, () => url, () => token, clientId);
	token = await client.login(PASSWORD, "", "Tests");
	// Lets tests call endpoints the client doesn't wrap.
	(client as unknown as { token: () => string | null }).token = () => token;
	return client;
}

/** A LocalStore on a plain folder. Trash moves files into `<root>/.trash-test`. */
export class FolderStore implements LocalStore {
	constructor(readonly root: string) {}

	private abs(path: string): string {
		return join(this.root, path);
	}

	private async walk(dir: string): Promise<string[]> {
		const out: string[] = [];
		let entries;
		try {
			entries = await readdir(this.abs(dir), { withFileTypes: true });
		} catch {
			return out;
		}
		for (const e of entries) {
			if (e.name.startsWith(".")) continue;
			const p = dir ? `${dir}/${e.name}` : e.name;
			if (e.isDirectory()) out.push(...(await this.walk(p)));
			else out.push(p);
		}
		return out;
	}

	private async info(path: string): Promise<LocalFileInfo> {
		const s = await stat(this.abs(path));
		return { path, mtime: Math.round(s.mtimeMs), size: s.size };
	}

	async listPages() {
		const files = (await this.walk("")).filter(isSyncablePage);
		return Promise.all(files.map((f) => this.info(f)));
	}
	async listAttachments() {
		return Promise.all((await this.walk(ATTACHMENTS_DIR)).map((f) => this.info(f)));
	}
	async listSpaceFolders() {
		const entries = await readdir(this.root, { withFileTypes: true });
		return entries.filter((e) => e.isDirectory() && isValidName(e.name) && e.name !== ATTACHMENTS_DIR).map((e) => e.name);
	}
	async folderHasPages(folder: string) {
		return (await this.walk(folder)).some(isSyncablePage);
	}
	async readText(path: string) {
		try {
			return await readFile(this.abs(path), "utf8");
		} catch {
			return null;
		}
	}
	async writeText(path: string, content: string) {
		await mkdir(dirname(this.abs(path)), { recursive: true });
		await writeFile(this.abs(path), content);
		return this.info(path);
	}
	async readBinary(path: string) {
		try {
			const b = await readFile(this.abs(path));
			return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
		} catch {
			return null;
		}
	}
	async writeBinary(path: string, data: ArrayBuffer) {
		await mkdir(dirname(this.abs(path)), { recursive: true });
		await writeFile(this.abs(path), Buffer.from(data));
		return this.info(path);
	}
	async trash(path: string) {
		// Like a real trash, never collide with something trashed earlier.
		let dest = join(this.root, ".trash-test", path);
		for (let n = 2; existsSync(dest); n++) dest = join(this.root, ".trash-test", `${path} ${n}`);
		await mkdir(dirname(dest), { recursive: true });
		await rename(this.abs(path), dest);
	}
	async rename(from: string, to: string) {
		await mkdir(dirname(this.abs(to)), { recursive: true });
		await rename(this.abs(from), this.abs(to));
	}
	async ensureFolder(path: string) {
		await mkdir(this.abs(path), { recursive: true });
	}
	async removeFolderIfEmpty(path: string) {
		// Like Quire, a folder holding only its page order counts as empty.
		try {
			const entries = await readdir(this.abs(path));
			if (entries.some((name) => name !== ".order.json")) return;
			await rm(this.abs(path), { recursive: true });
		} catch {
			// not empty or not there
		}
	}
	async readMetaFile(path: string) {
		try {
			return await readFile(this.abs(path), "utf8");
		} catch {
			return null;
		}
	}
	async writeMetaFile(path: string, content: string | null) {
		if (content === null) {
			await rm(this.abs(path), { force: true });
			return;
		}
		await mkdir(dirname(this.abs(path)), { recursive: true });
		await writeFile(this.abs(path), content);
	}
}

/** A BaseStore in memory. */
export class MemoryBases implements BaseStore {
	readonly map = new Map<string, string>();
	async get(rev: string) {
		return this.map.get(rev) ?? null;
	}
	async put(rev: string, content: string) {
		this.map.set(rev, content);
	}
	async retain(keep: Set<string>) {
		for (const k of [...this.map.keys()]) if (!keep.has(k)) this.map.delete(k);
	}
}

export async function tempDir(): Promise<string> {
	return mkdtemp(join(tmpdir(), "quire-local-"));
}
