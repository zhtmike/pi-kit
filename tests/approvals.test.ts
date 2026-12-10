import assert from "node:assert/strict";
import { ALL_ACTIONS, actionOfShape, foldGrants, isApprovalAction, refuseCovered, type GrantEntry } from "../src/approvals.ts";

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

t("refuseCovered: only the coarse destructive grant covers the refuse rows", () => {
	assert.equal(refuseCovered(new Set()), false);
	assert.equal(refuseCovered(new Set(["commit", "push", "pr", "comment", "tag", "release"])), false);
	assert.equal(refuseCovered(new Set(["destructive"])), true);
	assert.equal(refuseCovered(new Set(["push", "destructive"])), true);
});


// --- foldGrants — the active branch, validated, grants permanent for the session ----------------

const T = "pi-kit-approvals";
const E = (data: unknown, customType = T): GrantEntry => ({ type: "custom", customType, data });
const sorted = (s: Set<string>) => [...s].sort();

t("foldGrants: a grant on a sibling branch is absent from the fold; back on its branch it is in force", () => {
	const grant = E({ granted: ["push"], source: "user" });
	const a = E({ granted: ["commit"] });
	const b = E({ granted: ["pr"] });
	assert.deepEqual(sorted(foldGrants([grant, b], T)), ["pr", "push"]); // the leaf under b
	assert.deepEqual(sorted(foldGrants([grant, a], T)), ["commit", "push"]); // /tree to the a branch
	assert.deepEqual(sorted(foldGrants([grant], T)), ["push"]); // /tree to before either
});

t("foldGrants: a legacy clear is inert — the grant before it stays, and /tree to before the grant drops it", () => {
	// A quit under an older version wrote a clear after the grant; the grant is permanent now.
	const grant = E({ granted: ["push", "destructive"] });
	const clear = E({ cleared: true });
	assert.deepEqual(sorted(foldGrants([grant, clear], T)), ["destructive", "push"]);
	assert.deepEqual(sorted(foldGrants([grant], T)), ["destructive", "push"]);
	assert.deepEqual(sorted(foldGrants([clear], T)), []);
});

t("foldGrants: clears no longer terminate — every valid grant on the branch stands", () => {
	const file = [E({ granted: ["push"] }), E({ cleared: true }), E({ granted: ["commit"] }), E({ granted: ["pr"] })];
	assert.deepEqual(sorted(foldGrants(file, T)), ["commit", "pr", "push"]);
});

t("foldGrants: malformed data folds to nothing it did not validly say — never throws", () => {
	const bad = [
		E({ granted: "push" }), // a string, not an array: no characters become actions
		E({ cleared: true, granted: ["tag"] }), // a legacy clear carrying grants: inert, never a grant
		E({ granted: ["bogus", "commit", 3] }), // unknown names drop, the known one stays
		E({ cleared: "yes" }), // only exactly true marks a legacy clear
		E(null),
		E(undefined),
		E("text"),
	];
	assert.deepEqual(sorted(foldGrants(bad, T)), ["commit"]);
});

t("foldGrants: entries of another customType and non-custom entries are ignored", () => {
	const other = E({ granted: ["push"] }, "some-other-extension");
	const msg: GrantEntry = { type: "message" };
	assert.deepEqual(sorted(foldGrants([other, msg, E({ granted: ["commit"] })], T)), ["commit"]);
});

t("foldGrants: an empty or legacy branch with no entries of ours is an empty set", () => {
	assert.deepEqual(sorted(foldGrants([], T)), []);
	assert.deepEqual(sorted(foldGrants([{ type: "message" }], T)), []);
});

process.exit(failures === 0 ? 0 : 1);
