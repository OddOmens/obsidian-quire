// A small diagnostic log, written to debug.log in the plugin's folder, so
// problems that only happen inside Obsidian can be looked at afterwards
// without opening the developer console. It holds messages and errors only,
// never page contents or the session token.

import type { App } from "obsidian";

/** Keep the log from growing without limit: start over past this size. */
const MAX_BYTES = 200_000;

export class DebugLog {
	private queue: Promise<void> = Promise.resolve();

	constructor(
		private readonly app: App,
		private readonly path: string,
		/** Whether logging is turned on (Settings → Advanced). */
		private readonly enabled: () => boolean = () => true,
	) {}

	/** Adds a timestamped line. Never throws; logging must not break the plugin. */
	write(message: string, err?: unknown): void {
		if (!this.enabled()) return;
		const detail = err instanceof Error ? ` | ${err.name}: ${err.message}\n${err.stack ?? ""}` : err !== undefined ? ` | ${String(err)}` : "";
		const line = `${new Date().toISOString()} ${message}${detail}\n`;
		this.queue = this.queue
			.then(async () => {
				const adapter = this.app.vault.adapter;
				if ((await adapter.exists(this.path)) && ((await adapter.stat(this.path))?.size ?? 0) > MAX_BYTES) {
					await adapter.write(this.path, line);
				} else {
					await adapter.append(this.path, line);
				}
			})
			.catch(() => {});
	}
}
