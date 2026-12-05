// Live change events from Quire (GET /api/events, server-sent events).
//
// Obsidian's requestUrl can't stream, and a browser EventSource can't send a
// bearer token, so on desktop this opens the stream with Node's http module.
// On mobile there is no Node; the plugin polls instead.

import { Platform } from "obsidian";
import type { ChangeEvent } from "./types";

export interface EventStreamOptions {
	url: () => string;
	token: () => string | null;
	onEvent: (event: ChangeEvent) => void;
	/** Called with true when connected and false when the connection drops. */
	onStatus?: (connected: boolean) => void;
}

/** Whether live events can be used on this device. */
export function liveEventsSupported(): boolean {
	return Platform.isDesktopApp;
}

/**
 * Keeps a connection to Quire's event stream open, reconnecting with a
 * growing delay after failures. Returns a function that closes it.
 */
export function openEventStream(options: EventStreamOptions): () => void {
	let closed = false;
	let retryDelay = 2000;
	let timer: number | null = null;
	let request: { destroy: () => void } | null = null;

	const scheduleReconnect = () => {
		options.onStatus?.(false);
		if (closed) return;
		timer = window.setTimeout(connect, retryDelay);
		retryDelay = Math.min(retryDelay * 2, 60000);
	};

	function connect() {
		timer = null;
		const token = options.token();
		const base = options.url().replace(/\/+$/, "");
		if (closed || !token || !base) return;
		let url: URL;
		try {
			url = new URL(base + "/api/events");
		} catch {
			return; // A malformed address; settings will show the problem.
		}
		// eslint-disable-next-line @typescript-eslint/no-require-imports
		const http = url.protocol === "https:" ? require("https") : require("http");
		let buffer = "";
		// 'end' and 'error' can both fire for one connection; reconnect once.
		let finished = false;
		const fail = () => {
			if (finished) return;
			finished = true;
			scheduleReconnect();
		};
		const req = http.get(
			url,
			{ headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" } },
			(res: NodeJS.ReadableStream & { statusCode?: number; setEncoding: (e: string) => void; resume: () => void }) => {
				if (res.statusCode !== 200) {
					res.resume();
					fail();
					return;
				}
				retryDelay = 2000;
				options.onStatus?.(true);
				res.setEncoding("utf8");
				res.on("data", (chunk: string) => {
					buffer += chunk;
					// Events end with a blank line.
					let end: number;
					while ((end = buffer.indexOf("\n\n")) >= 0) {
						const block = buffer.slice(0, end);
						buffer = buffer.slice(end + 2);
						const data = block
							.split("\n")
							.filter((l) => l.startsWith("data:"))
							.map((l) => l.slice(5).trim())
							.join("\n");
						if (!data) continue; // a comment or keep-alive ping
						try {
							options.onEvent(JSON.parse(data) as ChangeEvent);
						} catch {
							// Ignore anything that isn't an event.
						}
					}
				});
				res.on("end", fail);
				res.on("error", fail);
			},
		);
		req.on("error", fail);
		request = req;
	}

	connect();
	return () => {
		closed = true;
		if (timer !== null) window.clearTimeout(timer);
		request?.destroy();
		options.onStatus?.(false);
	};
}
