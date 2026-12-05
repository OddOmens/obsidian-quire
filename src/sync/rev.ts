// Quire identifies each version of a page by a short content hash: the first
// 8 bytes of the SHA-256 of the file, in hex (vault.Rev on the server).
// Computing the same hash locally lets the sync engine tell whether a file
// changed without asking the server.

export async function rev(content: string): Promise<string> {
	const bytes = new TextEncoder().encode(content);
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return Array.from(new Uint8Array(digest).slice(0, 8))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}
