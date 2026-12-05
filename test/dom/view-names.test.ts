// Quire's views must not replace Obsidian's own view methods by accident. A
// method named "open" once replaced the one Obsidian calls to put a view on
// screen, which left the calendar's tab blank.

import { describe, expect, it } from "vitest";
import { QuireCalendarView } from "../../src/organizer/calendar";
import { QuireDatabaseView } from "../../src/organizer/database";
import { QuireGraphView } from "../../src/organizer/graph";
import { QuireOverviewView } from "../../src/organizer/overview";
import { QuirePagePanelView } from "../../src/organizer/page-panel";
import { QuireSidebarView } from "../../src/organizer/sidebar";
import { QuireTasksView } from "../../src/organizer/tasks";

/** Methods of Obsidian's View and Component that subclasses must leave alone. */
const RESERVED = ["open", "close", "load", "unload", "onload", "onunload", "register", "registerEvent", "registerDomEvent", "registerInterval", "addChild", "removeChild", "onResize", "addAction", "onPaneMenu", "onHeaderMenu", "onTabMenu", "getEphemeralState", "setEphemeralState"];

describe("Quire views", () => {
	for (const view of [QuireCalendarView, QuireDatabaseView, QuireGraphView, QuireOverviewView, QuirePagePanelView, QuireSidebarView, QuireTasksView]) {
		it(`${view.name} doesn't replace Obsidian's view methods`, () => {
			const own = Object.getOwnPropertyNames(view.prototype);
			expect(own.filter((name) => RESERVED.includes(name))).toEqual([]);
		});
	}
});
