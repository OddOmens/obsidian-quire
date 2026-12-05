// Quire's web bookmarks and embeds, in reading view:
//   [Title](https://example.com "bookmark")   a card with the page's title,
//                                             description and picture
//   [Title](https://youtu.be/… "embed")        the site's player, for the
//                                             sites Quire allows (embeds.ts)
// The card's details come from Quire's server, which fetches the page once
// and remembers it; without a connection the link stays a plain link.

import type { MarkdownPostProcessorContext } from "obsidian";
import type { LinkPreview } from "../api/types";
import type QuirePlugin from "../main";
import { embedFor } from "@/editor/embeds";

/** Link previews already fetched this session, by address. */
const previews = new Map<string, Promise<LinkPreview | null>>();

/** The link's title attribute, which Obsidian may move into aria-label. */
function linkKind(a: HTMLAnchorElement): string {
	return (a.getAttribute("title") ?? a.getAttribute("aria-label") ?? "").trim().toLowerCase();
}

export function quireLinkProcessor(plugin: QuirePlugin) {
	return (el: HTMLElement, _ctx: MarkdownPostProcessorContext): void => {
		if (!plugin.settings.renderQuireSyntax) return;
		for (const a of Array.from(el.querySelectorAll<HTMLAnchorElement>("a.external-link"))) {
			const kind = linkKind(a);
			if (kind === "embed") renderEmbed(a);
			else if (kind === "bookmark") renderBookmark(plugin, a);
		}
	};
}

function renderEmbed(a: HTMLAnchorElement): void {
	const embed = embedFor(a.href);
	if (!embed) return; // Not a site Quire embeds: leave the link.
	const box = createDiv({ cls: "quire-embed" });
	if (embed.maxWidth) box.style.maxWidth = `${embed.maxWidth}px`;
	const frame = box.createEl("iframe", {
		attr: {
			src: embed.src,
			title: a.textContent || embed.provider,
			loading: "lazy",
			allowfullscreen: "",
			referrerpolicy: "strict-origin-when-cross-origin",
			sandbox: "allow-scripts allow-same-origin allow-popups allow-presentation allow-forms",
			allow: "autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-write",
		},
	});
	if (embed.ratio) frame.style.aspectRatio = String(embed.ratio);
	else frame.style.height = `${embed.height ?? 400}px`;
	const caption = box.createDiv({ cls: "quire-embed-caption" });
	caption.createEl("a", { text: a.textContent || embed.provider, href: a.href, cls: "external-link" });
	caption.createSpan({ text: ` · ${embed.provider}`, cls: "quire-muted" });
	replaceLink(a, box);
}

function renderBookmark(plugin: QuirePlugin, a: HTMLAnchorElement): void {
	const url = a.href;
	if (!plugin.isSignedIn()) return;
	let pending = previews.get(url);
	if (!pending) {
		pending = plugin.client.linkPreview(url).catch(() => null);
		previews.set(url, pending);
	}
	void pending.then((pv) => {
		if (!pv || !a.isConnected) return;
		const card = createEl("a", { cls: "quire-bookmark", href: url });
		card.setAttr("target", "_blank");
		card.setAttr("rel", "noopener");
		const text = card.createDiv({ cls: "quire-bookmark-text" });
		text.createDiv({ text: pv.title || a.textContent || url, cls: "quire-bookmark-title" });
		if (pv.description) text.createDiv({ text: pv.description, cls: "quire-bookmark-desc" });
		const site = text.createDiv({ cls: "quire-bookmark-site" });
		if (pv.icon?.startsWith("https://")) site.createEl("img", { attr: { src: pv.icon, alt: "", referrerpolicy: "no-referrer" } });
		site.createSpan({ text: pv.site || new URL(url).hostname });
		if (pv.image?.startsWith("https://")) card.createEl("img", { cls: "quire-bookmark-image", attr: { src: pv.image, alt: "", referrerpolicy: "no-referrer" } });
		replaceLink(a, card);
	});
}

/**
 * Puts a block in place of a link. A bookmark or embed sits on a line of its
 * own, so its paragraph is replaced when the link is all it holds.
 */
function replaceLink(a: HTMLAnchorElement, block: HTMLElement): void {
	const p = a.parentElement;
	if (p?.tagName === "P" && p.textContent?.trim() === a.textContent?.trim()) p.replaceWith(block);
	else a.replaceWith(block);
}
