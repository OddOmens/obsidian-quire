// Saving a file into Quire's attachments/ folder from the block editor: a
// pasted or dropped picture, or a file added to a database's file column.

import { normalizePath } from "obsidian";
import type QuirePlugin from "../main";
import { ATTACHMENTS_DIR, quireAttachmentName } from "../paths";

const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i;
const VIDEO = /\.(mp4|webm|mov|m4v)$/i;

/** Saves a file to attachments/, named the way Quire names uploads (adding -2, -3… when taken), and says what it is. */
export async function saveAttachment(plugin: QuirePlugin, file: File): Promise<{ path: string; kind: "image" | "video" | "file"; name: string }> {
	const { vault } = plugin.app;
	const vaultPath = (p: string) => normalizePath(plugin.paths.toVault(p));
	if (!vault.getAbstractFileByPath(vaultPath(ATTACHMENTS_DIR))) await vault.createFolder(vaultPath(ATTACHMENTS_DIR));
	const name = quireAttachmentName(file.name || "file");
	const dot = name.lastIndexOf(".");
	const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
	let path = `${ATTACHMENTS_DIR}/${name}`;
	for (let n = 2; vault.getAbstractFileByPath(vaultPath(path)); n++) path = `${ATTACHMENTS_DIR}/${stem}-${n}${ext}`;
	await vault.createBinary(vaultPath(path), await file.arrayBuffer());
	const kind = IMAGE.test(path) ? "image" : VIDEO.test(path) ? "video" : "file";
	return { path, kind, name: file.name || name };
}
