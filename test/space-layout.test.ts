import { describe, expect, it } from "vitest";
import { addSection, layoutOf, moveSection, moveSpace, orderOf, removeSection, renameSection, sectionNameProblem } from "../src/organizer/space-layout";

const base = layoutOf(["Recipes", "Work", "Home", "Vehicles", "Medical"], [
	{ name: "Family", spaces: ["Home", "Vehicles"] },
	{ name: "Knowledge", spaces: ["Medical", "Gone"] },
]);

describe("space layout", () => {
	it("splits spaces into loose ones and sections, dropping spaces that are gone", () => {
		expect(base.loose).toEqual(["Recipes", "Work"]);
		expect(base.sections[1].spaces).toEqual(["Medical"]);
		expect(orderOf(base)).toEqual(["Recipes", "Work", "Home", "Vehicles", "Medical"]);
	});

	it("moves a space within its group and between groups", () => {
		expect(moveSpace(base, "Work", null, 0).loose).toEqual(["Work", "Recipes"]);
		const moved = moveSpace(base, "Recipes", 0, 1);
		expect(moved.loose).toEqual(["Work"]);
		expect(moved.sections[0].spaces).toEqual(["Home", "Recipes", "Vehicles"]);
		expect(moveSpace(base, "Medical", null, 99).loose).toEqual(["Recipes", "Work", "Medical"]);
		// The original is left alone.
		expect(base.loose).toEqual(["Recipes", "Work"]);
	});

	it("adds, renames, reorders and removes headings", () => {
		const added = addSection(addSection(base));
		expect(added.sections.map((s) => s.name)).toEqual(["Family", "Knowledge", "New section", "New section 2"]);
		expect(renameSection(base, 0, "  Our   family ").sections[0].name).toBe("Our family");
		expect(moveSection(base, 1, -1).sections.map((s) => s.name)).toEqual(["Knowledge", "Family"]);
		const removed = removeSection(base, 0);
		expect(removed.sections.map((s) => s.name)).toEqual(["Knowledge"]);
		expect(removed.loose).toEqual(["Recipes", "Work", "Home", "Vehicles"]);
	});

	it("checks heading names as Quire does", () => {
		expect(sectionNameProblem(base, 0, " ")).toMatch(/needs a name/);
		expect(sectionNameProblem(base, 0, "knowledge")).toMatch(/already/);
		expect(sectionNameProblem(base, 0, "x".repeat(61))).toMatch(/60/);
		expect(sectionNameProblem(base, 0, "Family")).toBeNull();
	});
});
