import assert from "node:assert/strict";
import { ALL_ACTIONS, actionOfShape, foldEntry, foldGrants, isApprovalAction, refuseCovered, type GrantEntry } from "../src/approvals.ts";

let failures = 0;
const t = (name: string, fn: () => void) => {
	try {
		fn();
		console.log(`ok - ${name}`);
	} catch (e) {
		failures++;
		console.error(`FAIL - ${name}: ${(e as Error).message}`);
	}
};

t("the coverable vocabulary is seven single-word actions (every gate action plus the coarse destructive grant)", () => {
	assert.deepEqual([...ALL_ACTIONS], ["commit", "push", "pr", "comment", "tag", "release", "destructive"]);
	assert.equal(isApprovalAction("commit"), true);
	assert.equal(isApprovalAction("merge"), false);
});

t("shape→action: one ask-tier action per gated command shape; commit and destructive have no shape", () => {
	assert.equal(actionOfShape("git push"), "push");
	assert.equal(actionOfShape("gh pr create"), "pr");
	assert.equal(actionOfShape("gh pr edit"), "pr"); // one trust domain: the PR compose surface
	assert.equal(actionOfShape("gh comment"), "comment");
	assert.equal(actionOfShape("git tag"), "tag");
	assert.equal(actionOfShape("gh release"), "release");
	assert.equal(actionOfShape("git reset"), undefined);
	assert.equal(actionOfShape("git commit"), undefined); // bash git commit is refuse-tier; the commit tool gates directly
});

t("fold: grants accumulate in file order; a clear terminates what precedes it", () => {
	let s = new Set<string>() as any;
	s = foldEntry(s, { granted: ["push"] });
	s = foldEntry(s, { granted: ["commit"] });
	assert.deepEqual([...s].sort(), ["commit", "push"]);
	s = foldEntry(s, { cleared: true });
	assert.deepEqual([...s], []);
	s = foldEntry(s, { granted: ["pr"] });
	assert.deepEqual([...s], ["pr"]);
});

t("refuseCovered: only the coarse destructive grant covers the refuse rows", () => {
	assert.equal(refuseCovered(new Set()), false);
	assert.equal(refuseCovered(new Set(["commit", "push", "pr", "comment", "tag", "release"])), false);
	assert.equal(refuseCovered(new Set(["destructive"])), true);
	assert.equal(refuseCovered(new Set(["push", "destructive"])), true);
});


// --- foldGrants — the active branch, validated, with a quit ending grants in time ---------------

const T = "pi-kit-approvals";
const E = (id: string, data: unknown, customType = T): GrantEntry => ({ type: "custom", id, customType, data });
const sorted = (s: Set<string>) => [...s].sort();

t("foldGrants: a grant on a sibling branch is absent from the fold; back on its branch it is in force", () => {
	const file = [E("g", { granted: ["push"], source: "user" }), E("a", { granted: ["commit"] }), E("b", { granted: ["pr"] })];
	assert.deepEqual(sorted(foldGrants([file[0]!, file[2]!], file, T)), ["pr", "push"]); // the leaf under b
	assert.deepEqual(sorted(foldGrants([file[0]!, file[1]!], file, T)), ["commit", "push"]); // /tree to the a branch
	assert.deepEqual(sorted(foldGrants([file[0]!], file, T)), ["push"]); // /tree to before either
});

t("foldGrants: a quit ends grants in time — /tree to before the clear resurrects nothing, wherever the leaf goes", () => {
	// grant → quit (clear at the leaf) → resume → /tree to before the clear: still empty.
	const file = [E("g", { granted: ["push", "destructive"] }), E("c", { cleared: true })];
	assert.deepEqual(sorted(foldGrants([file[0]!], file, T)), []);
	assert.deepEqual(sorted(foldGrants(file, file, T)), []);
	// A clear on an abandoned branch still counts: the quit it records happened.
	const abandoned = [E("g", { granted: ["push"] }), E("c", { cleared: true }), E("g2", { granted: ["pr"] })];
	assert.deepEqual(sorted(foldGrants([abandoned[0]!, abandoned[2]!], abandoned, T)), ["pr"]); // a new branch from before the clear: push is dead, pr (after the clear) is live
	// A clear before any grant ends nothing that comes later.
	const later = [E("c", { cleared: true }), E("g", { granted: ["commit"] })];
	assert.deepEqual(sorted(foldGrants(later, later, T)), ["commit"]);
});

t("foldGrants: a clear on the branch terminates what precedes it, and a later grant stands", () => {
	const file = [E("g1", { granted: ["push"] }), E("g2", { granted: ["commit"] }), E("c", { cleared: true }), E("g3", { granted: ["pr"] })];
	assert.deepEqual(sorted(foldGrants(file, file, T)), ["pr"]);
	assert.deepEqual(sorted(foldGrants(file.slice(0, 3), file, T)), []);
});

t("foldGrants: malformed data folds to nothing it did not validly say — never throws", () => {
	const bad = [
		E("s", { granted: "push" }), // a string, not an array: no characters become actions
		E("o", { cleared: true, granted: ["tag"] }), // a clear with grants in one entry: the clear wins, as foldEntry
		E("b", { granted: ["bogus", "commit", 3] }), // unknown names drop, the known one stays
		E("y", { cleared: "yes" }), // only exactly true clears
		E("n", null),
		E("u", undefined),
		E("x", "text"),
	];
	assert.deepEqual(sorted(foldGrants(bad, bad, T)), ["commit"]);
	assert.deepEqual(sorted(foldGrants([E("g", { granted: ["push"] }), E("c", { cleared: "yes" })], [E("g", { granted: ["push"] }), E("c", { cleared: "yes" })], T)), ["push"]);
});

t("foldGrants: entries of another customType, non-custom entries, and entries the file does not position are ignored or dead", () => {
	const other = E("o", { granted: ["push"] }, "some-other-extension");
	const msg: GrantEntry = { type: "message", id: "m" };
	const unpositioned = { type: "custom", customType: T, data: { granted: ["pr"] } }; // no id: cannot be placed in time — dead
	const file = [other, msg, E("g", { granted: ["commit"] })];
	assert.deepEqual(sorted(foldGrants([other, msg, file[2]!, unpositioned], file, T)), ["commit"]);
	assert.deepEqual(sorted(foldGrants([unpositioned], [unpositioned], T)), []);
});

t("foldGrants: a duplicated id takes its earliest file position — the fail-closed side in both directions", () => {
	const laterGrant = [E("dup", { granted: ["push"] }), E("c", { cleared: true }), E("dup", { granted: ["pr"] })];
	assert.deepEqual(sorted(foldGrants([laterGrant[0]!, laterGrant[2]!], laterGrant, T)), []); // the second "dup" is read at the first position: dead
	assert.deepEqual(sorted(foldGrants([laterGrant[2]!], laterGrant, T)), []);
	const laterClear = [E("dup", { granted: ["push"] }), E("dup", { cleared: true })]; // a grant's id duplicated onto a later clear
	assert.deepEqual(sorted(foldGrants(laterClear, laterClear, T)), []);
});

t("foldGrants: an empty or legacy branch with no entries of ours is an empty set", () => {
	assert.deepEqual(sorted(foldGrants([], [], T)), []);
	assert.deepEqual(sorted(foldGrants([{ type: "message", id: "u" }], [{ type: "message", id: "u" }], T)), []);
});

process.exit(failures === 0 ? 0 : 1);
