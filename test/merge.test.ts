import { describe, expect, it } from "vitest";
import { mergeText } from "../src/sync/merge";
import { rev } from "../src/sync/rev";
import { quireAttachmentName, isSyncablePage } from "../src/paths";

describe("mergeText", () => {
	it("combines edits to different lines", () => {
		const base = "one\ntwo\nthree\nfour";
		const local = "ONE\ntwo\nthree\nfour";
		const remote = "one\ntwo\nthree\nFOUR";
		expect(mergeText(base, local, remote)).toEqual({ conflict: false, text: "ONE\ntwo\nthree\nFOUR" });
	});

	it("marks edits to the same line as a conflict", () => {
		const r = mergeText("a\nb\nc", "a\nB1\nc", "a\nB2\nc");
		expect(r.conflict).toBe(true);
		expect(r.text).toBe("a\n<<<<<<< Obsidian\nB1\n=======\nB2\n>>>>>>> Quire\nc");
	});

	it("treats the same edit on both sides as no conflict", () => {
		expect(mergeText("a\nb", "a\nc", "a\nc")).toEqual({ conflict: false, text: "a\nc" });
	});
});

describe("rev", () => {
	it("matches Quire's hash: first 8 bytes of SHA-256, hex", async () => {
		// sha256("hello") = 2cf24dba5fb0a30e26e83b2ac5b9e29e...
		expect(await rev("hello")).toBe("2cf24dba5fb0a30e");
	});
});

describe("paths", () => {
	it("names attachments the way Quire's server does", () => {
		expect(quireAttachmentName("Pasted image 20261114.png")).toBe("Pasted-image-20261114.png");
		expect(quireAttachmentName("(draft) #1.pdf")).toBe("draft---1.pdf");
	});

	it("syncs only valid pages inside a space", () => {
		expect(isSyncablePage("Space/Page.md")).toBe(true);
		expect(isSyncablePage("Loose.md")).toBe(false);
		expect(isSyncablePage("attachments/x.md")).toBe(false);
		expect(isSyncablePage("Space/.hidden.md")).toBe(false);
		expect(isSyncablePage("Space/What?.md")).toBe(false);
	});
});
