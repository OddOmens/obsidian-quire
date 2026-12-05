// Builds the editor preview into dev/editor-preview/out:
//   preview.js   the page, bundled
//   styles.css   the plugin's stylesheet (run `npm run build` first)
//   app.css      Obsidian's own stylesheet, read from the installed app
//   lib/         Obsidian's MathJax, Mermaid and PDF.js, from the installed app
//   sample/      the sample space the page is read from
// Then serve out/ (python3 -m http.server -d dev/editor-preview/out 8299).

import esbuild from "esbuild";
import { copyFileSync, cpSync, mkdirSync, openSync, readSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "out");
const OBSIDIAN_ASAR = process.env.OBSIDIAN_ASAR ?? "/Applications/Obsidian.app/Contents/Resources/obsidian.asar";
mkdirSync(out, { recursive: true });

await esbuild.build({
	entryPoints: [join(here, "preview.tsx")],
	bundle: true,
	outfile: join(out, "preview.js"),
	format: "iife",
	jsx: "automatic",
	loader: { ".css": "empty" },
	alias: { obsidian: join(here, "obsidian-stub.ts") },
	define: { "process.env.NODE_ENV": '"development"' },
	tsconfig: join(here, "../../tsconfig.json"),
	logLevel: "warning",
});

copyFileSync(join(here, "index.html"), join(out, "index.html"));
copyFileSync(join(here, "../../styles.css"), join(out, "styles.css"));
cpSync(join(here, "sample"), join(out, "sample"), { recursive: true });
const asar = openAsar(OBSIDIAN_ASAR);
asar.extract("app.css", out);
asar.extract("lib/mermaid.min.js", out);
asar.extract("lib/mathjax", out);
asar.extract("lib/pdfjs/pdf.min.mjs", out);
asar.extract("lib/pdfjs/pdf.worker.min.mjs", out);
console.log(`Built ${out}`);

/**
 * Opens an Electron .asar archive (a JSON index after a small header, then
 * the files' bytes) for copying files or folders out of it.
 */
function openAsar(archive) {
	const fd = openSync(archive, "r");
	const head = Buffer.alloc(16);
	readSync(fd, head, 0, 16, 0);
	const headerSize = head.readUInt32LE(4);
	const indexLength = head.readUInt32LE(12);
	const indexBytes = Buffer.alloc(indexLength);
	readSync(fd, indexBytes, 0, indexLength, 16);
	const index = JSON.parse(indexBytes.toString());
	const dataStart = 8 + headerSize;

	/** Copies a file or folder from the archive to the same path under `dest`. */
	function extract(path, dest) {
		let entry = index;
		for (const part of path.split("/")) entry = entry.files?.[part];
		if (!entry) throw new Error(`${path} isn't in ${archive}`);
		copyEntry(entry, path, dest);
	}

	function copyEntry(entry, path, dest) {
		if (entry.files) {
			for (const [name, child] of Object.entries(entry.files)) copyEntry(child, `${path}/${name}`, dest);
			return;
		}
		const data = Buffer.alloc(entry.size);
		readSync(fd, data, 0, entry.size, dataStart + Number(entry.offset));
		mkdirSync(dirname(join(dest, path)), { recursive: true });
		writeFileSync(join(dest, path), data);
	}

	return { extract };
}
