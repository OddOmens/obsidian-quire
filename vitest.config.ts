import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit tests: pure logic only, no Obsidian and no server.
export default defineConfig({
	resolve: { alias: { "@": fileURLToPath(new URL("./src/quire-editor", import.meta.url)), "next-themes": fileURLToPath(new URL("./src/quire-editor/shims/next-themes.ts", import.meta.url)), sonner: fileURLToPath(new URL("./src/quire-editor/shims/sonner.ts", import.meta.url)), "react-router": fileURLToPath(new URL("./src/quire-editor/shims/react-router.tsx", import.meta.url)), obsidian: fileURLToPath(new URL("./test/dom/obsidian-stub.ts", import.meta.url)) } },
  test: { include: ["test/**/*.test.ts"], exclude: ["test/server/**", "test/dom/**"] },
	// Quire's own editor tests (test/quire) run here too: they need no server.
});
