// What Quire's block editor (src/quire-editor) asks of its surroundings,
// answered by the plugin. In Quire's web app these go to Quire's server; here
// they go to the server when the plugin has one, and to the vault's own
// files otherwise (pages, attachments, and databases through LocalTables).

import { Notice, normalizePath, TFile } from "obsidian";
import { ApiError, type EditorBridge } from "@/lib/api";
import { QuireError, UnreachableError } from "../api/client";
import { LocalTables, type TableFiles } from "../local-tables";
import type QuirePlugin from "../main";
import { stripMd } from "../paths";
import { saveAttachment } from "./attachments";

/** The vault side of LocalTables: Quire paths, read and written through Obsidian's adapter. */
function tableFiles(plugin: QuirePlugin): TableFiles {
	const vaultPath = (p: string) => normalizePath(plugin.paths.toVault(p));
	return {
		read: async (path) => {
			const adapter = plugin.app.vault.adapter;
			return (await adapter.exists(vaultPath(path))) ? adapter.read(vaultPath(path)) : null;
		},
		write: async (path, text) => {
			const existing = plugin.app.vault.getAbstractFileByPath(vaultPath(path));
			if (existing instanceof TFile) await plugin.app.vault.modify(existing, text);
			else await plugin.app.vault.adapter.write(vaultPath(path), text);
		},
		databases: async () =>
			plugin.app.vault
				.getMarkdownFiles()
				.filter((f) => plugin.pages.isDatabase(f))
				.flatMap((f) => {
					const q = plugin.paths.toQuire(f.path);
					return q === null ? [] : [{ path: q, title: f.basename }];
				}),
	};
}

/** A failure from the server (or the vault) in the form Quire's components expect. */
function asApiError(err: unknown): ApiError {
	if (err instanceof ApiError) return err;
	if (err instanceof QuireError) return new ApiError(err.status, err.message.charAt(0).toUpperCase() + err.message.slice(1), err.body);
	if (err instanceof UnreachableError) return new ApiError(0, "Can't reach your Quire server. Check your connection and try again.");
	return new ApiError(500, err instanceof Error ? err.message : String(err));
}

/** Saves text as a file the person downloads. */
function download(name: string, text: string): void {
	const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
	const a = document.body.createEl("a", { href: url, attr: { download: name } });
	a.click();
	a.remove();
	window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function createEditorBridge(plugin: QuirePlugin): EditorBridge {
	const { app } = plugin;
	const fileAt = (quirePath: string) => app.vault.getAbstractFileByPath(normalizePath(plugin.paths.toVault(quirePath)));
	const local = new LocalTables(tableFiles(plugin));

	return {
		note: async (path) => {
			const file = fileAt(path);
			if (!(file instanceof TFile)) throw new Error(`There's no page at ${path}.`);
			const content = await app.vault.cachedRead(file);
			// "database" makes an embed (![[Budget]]) show the database rather than its page text.
			const kind = plugin.pages.isDatabase(file) ? ("database" as const) : undefined;
			return { path, title: file.basename, folder: path.slice(0, path.lastIndexOf("/")), mtime: file.stat.mtime, size: file.stat.size, rev: "", words: 0, excerpt: "", tags: [], kind, content, backlinks: [], outgoing: [] };
		},

		evalFormulas: async (path, formulas) => {
			if (!plugin.backend.remote) throw new Error("Formulas are worked out by a Quire server.");
			return plugin.client.formulas(path, formulas);
		},

		openDatabase: (path) => {
			const file = fileAt(path);
			if (file instanceof TFile) void plugin.openDatabase(file, false);
		},

		request: async <T,>(method: string, url: string, body?: unknown): Promise<T> => {
			try {
				if (plugin.backend.remote) return await plugin.client.request<T>(method, url, body);
				return (await local.request(method, url, body)) as T;
			} catch (err) {
				throw asApiError(err);
			}
		},

		upload: (file) => saveAttachment(plugin, file),

		fileUrl: (path) => app.vault.adapter.getResourcePath(normalizePath(plugin.paths.toVault(path))),

		serverUrl: () => (plugin.backend.remote ? plugin.settings.serverUrl.replace(/\/+$/, "") : null),

		openLink: (target, from) => void app.workspace.openLinkText(target, normalizePath(plugin.paths.toVault(from))),

		notify: (message, { kind, action, sticky }) => {
			const fragment = createFragment((f) => {
				f.createSpan({ text: message });
				if (action) {
					const button = f.createEl("button", { text: action.label, cls: "quire-notice-action" });
					button.onclick = () => {
						action.onClick();
						notice.hide();
					};
				}
			});
			const notice = new Notice(fragment, sticky ? 0 : action ? 8000 : kind === "error" ? 6000 : 4000);
			return { hide: () => notice.hide() };
		},

		exportTable: (path) => {
			const name = `${stripMd(path).split("/").pop() ?? "Database"}.csv`;
			void (async () => {
				try {
					const csv = plugin.backend.remote
						? await plugin.client.exportTable(path)
						: await app.vault.adapter.read(normalizePath(plugin.paths.toVault(`${stripMd(path)}.csv`)));
					download(name, csv);
				} catch (err) {
					new Notice(`Couldn't download ${name}: ${asApiError(err).message}`);
				}
			})();
		},
	};
}
