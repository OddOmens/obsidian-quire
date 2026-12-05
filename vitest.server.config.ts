import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Integration tests against a real Quire server (see README "Development"),
// including views rendered in a simulated page (test/dom), where the
// "obsidian" package (types only) is replaced by a small stand-in.
export default defineConfig({
	resolve: { alias: { "@": fileURLToPath(new URL("./src/quire-editor", import.meta.url)), "next-themes": fileURLToPath(new URL("./src/quire-editor/shims/next-themes.ts", import.meta.url)), sonner: fileURLToPath(new URL("./src/quire-editor/shims/sonner.ts", import.meta.url)), "react-router": fileURLToPath(new URL("./src/quire-editor/shims/react-router.tsx", import.meta.url)), obsidian: fileURLToPath(new URL("./test/dom/obsidian-stub.ts", import.meta.url)) } },
	test: { include: ["test/server/**/*.test.ts", "test/dom/**/*.test.{ts,tsx}"], testTimeout: 30000, fileParallelism: false },
});
