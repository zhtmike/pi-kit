/**
 * pi-kit presentation — every composite human-facing text for the floors,
 * dialogs, tool results, and the statusbar footer, in one pure module (no
 * host imports). Decision-attached reasons stay with their decisions (claim
 * rows in claim.ts, classifier refusals in classify.ts); what lands here is
 * the composition: result bodies, dialog bodies, `[next: …]` hints, footer
 * labels. Hints and runtime refusals carry the workflow mechanics so the
 * tool schemas stay lean (docs/api.md's minimal-descriptions contract).
 */

import { ALL_ACTIONS } from "./approvals.ts";
import type { SoftSection } from "./config.ts";
import { githubErrorMessage, type AnchorMove, type PostComment } from "./post.ts";
import { trailerLines, type Identity } from "./identity.ts";
import { clipLine } from "./util.ts";

/** Wrap one chained next-step hint — appended to a result only when the step is real for the caller. */
function nextHint(text: string): string {
	return `[next: ${text}]`;
}

/** bind(tree) → the commit that spends the row. */
export function bindTreeNextHint(): string {
	return nextHint("commit(subject, body) spends the row — the staged tree must not change in between");
}

/** bind(post) → the gh post that spends the row. */
export function bindPostNextHint(): string {
	return nextHint("post with --body-file <the bound file> — the file must not change in between");
}

/** commit → the review-surface follow-ups and the session close-out. */
export function commitNextHint(): string {
	return nextHint("push when ready (git push is owner-checked); draft writes the PR body from the landed commits; checkout (action clean) clears this session's scratch once the work ships");
}

/** draft → the post tool that creates the PR from the checked body. */
export function draftNextHint(): string {
	return nextHint("post (kind pr, title, body <the checked body>) creates the PR — ask-tier (a pr grant or the dialog covers it)");
}

/** checkout worktree → work under the returned path. */
export function worktreeNextHint(): string {
	return nextHint("work under the returned path — its own git dir takes its own stamp");
}

/** approve → the granted ops run dialog-free; with `destructive` not among them, the blanket-approval follow-up instead. */
export function approveNextHint(destructiveUngranted = false): string {
	return destructiveUngranted
		? nextHint('if the approval covered every gate ("all gates", YOLO), call approve with destructive too — it overrides the refuse rows; the granted ops already run without a dialog')
		: nextHint("run the granted ops — they proceed without a dialog until this session quits");
}

// --- footer labels -------------------------------------------------------------------------

export function gateApprovedLabel(actions: string[]): string {
	return `approved: ${actions.join(", ")}`;
}

/** Dialog-safe command preview — one line, capped; never a wall of text over the TUI. */
export function previewCommand(cmd: string): string {
	const oneLine = cmd.replace(/\s+/g, " ").trim();
	return oneLine.length > 160 ? `${oneLine.slice(0, 157)}…` : oneLine;
}

// --- floor block reasons ---------------------------------------------------------------------

/** The shared claim-target refusal: an unexpanded path can name the wrong tree. */
export function unexpandedTargetReason(target: string): string {
	return `claim target '${target}' did not fully expand (unset variable or unsupported form) — name the path absolutely or run from inside the tree`;
}

export function ownerStampReason(): string {
	return "`.pi/OWNER.json` is the checkout stamp — tool-written only. Use checkout action 'status' to inspect it; the rows replace dead owners automatically.";
}

export function bindsFileReason(): string {
	return "`.pi/REVIEW_BINDS.json` is bind's record — tool-written only. Use bind (kind tree/post) to record; commit or a bound gh post to spend.";
}

export function postBindRefusal(file: string): string {
	return (
		`gh post refused — --body-file ${file} has no bind record. Compose the text and post it via the post tool (no bind needed), ` +
		"or write it to a file, bind it (bind kind post, path <file>), then re-run with --body-file. Inline --body, heredocs, and pipes are refused outright."
	);
}

export function uncoveredReason(cmd: string, suggestion: string): string {
	return `not covered: ${cmd}. Ask-tier shapes need a standing allow, a session approval, or the interactive dialog — headless runs get none of the dialog.${suggestion}`;
}

export function dialogRefusedReason(cmd: string): string {
	return `refused in dialog: ${cmd}`;
}

/** The appendEntry failure — surfaced at the point of failure (approve error, result annotation), one line, capped. */
export function approvalRecordFailedReason(err: string): string {
	const one = err.replace(/\s+/g, " ");
	return `approval record failed: ${one.length > 120 ? `${one.slice(0, 119)}…` : one}`;
}

// --- dialog bodies ----------------------------------------------------------------------------

/**
 * A dialog body's row budget — a 24-row terminal minus the selector's own chrome
 * (two borders, three spacers, the option list, the key hints). pi renders a dialog's
 * text unbounded and its option list last, so an over-tall body pushes the choices
 * off-screen; every approval dialog composes within this budget.
 */
export const DIALOG_MAX_ROWS = 12;

/** Keep `lines` within `max` rows: the head stays, the cut names how many lines were left out. */
export function fitLines(lines: readonly string[], max: number): string[] {
	if (lines.length <= max) return [...lines];
	const keep = Math.max(0, max - 1);
	return [...lines.slice(0, keep), `… (+${lines.length - keep} more lines)`];
}

export function askDialogTitle(): string {
	return "pi-kit: approve this command?";
}

/** The gated-command dialog: title, the one-line preview, then the classifier's reason within the budget. */
export function askDialogBody(cmd: string, reason: string): string {
	return [askDialogTitle(), previewCommand(cmd), ...fitLines(reason.split("\n").filter((l) => l !== ""), DIALOG_MAX_ROWS - 2)].join("\n");
}

export function commitDialogTitle(): string {
	return "pi-kit: commit the staged diff?";
}

/**
 * The commit dialog: title, subject, a note on where the message body lives, then the
 * staged stat within the budget — the subject and the files are what an approval reads;
 * the body is the landed commit's to read.
 */
export function commitDialogBody(stat: string, subject: string, messageLines: number): string {
	const note = messageLines > 1 ? [`(${messageLines - 1} more message lines — in the landed commit)`] : [];
	const statLines = stat.replace(/\n+$/, "") === "" ? [] : stat.replace(/\n+$/, "").split("\n"); // git pads file names: the first line keeps its leading space
	return [commitDialogTitle(), clipLine(subject, 160), ...note, "", ...fitLines(statLines, DIALOG_MAX_ROWS - 3 - note.length)].join("\n");
}

export const DIALOG_CHOICES_ONCE_REFUSE = ["Approve once", "Refuse"] as const;
export const DIALOG_CHOICES_SESSION = ["Approve once", "Approve for this session", "Refuse"] as const;

/** The tool-result annotation naming what covered a gated op (the audit line for one-time approvals). */
export function allowedViaNote(source: string): string {
	return `\n[pi-kit: allowed via ${source}]`;
}

// --- tool result bodies ------------------------------------------------------------------------

export function notInGitTreeReason(from: string): string {
	return `not inside a git work tree (from ${from}) — pass targetDir pointing inside the tree, or run from inside it`;
}

export function checkoutCleanBody(dir: string): string {
	return `deleted ${dir} (this session's scratch; siblings untouched)`;
}

export function checkoutWorktreeExists(path: string): string {
	return `worktree exists: ${path} (returned as-is — already current, or dirty: its edits are unlanded work)\n${worktreeNextHint()}`;
}

/** checkout worktree — synced to the checkout's HEAD for the next sequential lane. */
export function checkoutWorktreeSynced(path: string, sha: string): string {
	return `worktree synced ${path} to ${sha.slice(0, 12)} (clean tree — re-rooted at the checkout's HEAD)\n${worktreeNextHint()}`;
}

export function checkoutWorktreeCreated(path: string): string {
	return `worktree created (detached at HEAD): ${path}\nThe main checkout's claim is unchanged. A session working in that directory is a different git dir and takes its own stamp.\n${worktreeNextHint()}`;
}

export function piNotIgnoredReason(root: string, why: string): string {
	return `.pi/ is not gitignored in ${root} — ${why}. Add a '.pi/' line to .gitignore. pi-kit never edits ignore files.`;
}

export function unbornHeadReason(why: string, recall: string): string {
	return `the branch has no commits yet — ${why}. Land the first commit, then re-call ${recall}.`;
}

export function checkoutStatusBody(stamp: unknown, relation: string, sid: string, self: { pid: number; host: string }): string {
	return `claim stamp: ${JSON.stringify(stamp)}\nrelation: ${relation}; this session: ${sid}, this process: {pid ${self.pid}, host '${self.host}'}\nUse action 'claim' to apply the rows (replaces only a dead owner).`;
}

export function checkoutClaimBody(row: number, sid: string, root: string): string {
	return `claim holds (row ${row}): session ${sid} at ${root}`;
}

/** approve's result — the grants in force, the actions left out and what still stops for them; `destructive` among the left-out names the mid-run block. */
export function approveBody(actions: string[], source: string): string {
	const uncovered = ALL_ACTIONS.filter((a) => !actions.includes(a));
	const head = `recorded: ${actions.join(", ")} approved for this session ("${source}") — coverage until quit.`;
	if (uncovered.length === 0) return `${head} Every gate is covered.\n${nextHint("run — every gate action is covered until this session quits")}`;
	const yolo = uncovered.includes("destructive");
	return [
		`${head} Not granted: ${uncovered.join(", ")}.`,
		yolo
			? "A refuse shape — bash git commit (amend and --no-verify included), gh pr merge, gh pr review --approve, gh api prose, a push to a non-owner remote — still blocks mid-run naming the destructive grant; an ask shape not granted still raises its dialog."
			: "Those shapes still stop the run.",
		approveNextHint(yolo),
	].join("\n");
}

export function approveNotTuiReason(): string {
	return "approve records only in the owner's TUI session — lanes and headless runs never self-approve (their channel is standingAllows)";
}

export function bindBody(kind: "tree" | "post", hash: string, sid: string): string {
	return `bound ${kind} ${hash.slice(0, 12)} (session ${sid.slice(0, 8)}) — the commit/gh-post floors can spend it. Rows are hash-keyed; tree rows never count for the spender's own session.\n${kind === "tree" ? bindTreeNextHint() : bindPostNextHint()}`;
}

export function nothingStagedReason(): string {
	return "nothing staged — stage the diff with git add, then call commit (it commits the index, hooks on)";
}

/** commit's unbound refusal — one reason for every mode: the reviewer lane re-reviews until the tree converges. */
export function bindUnboundReason(): string {
	return (
		"refused: the staged tree is unbound — no fresh review of this exact diff is on record. " +
		"Dispatch ONE read-only reviewer lane with the review task in its brief and bind in its tools (the lane binds the tree it reviewed), then re-call commit; " +
		"re-review after any further edits until the staged tree matches the bound tree."
	);
}

/** commit's lane refusal — the landing gate stays with the parent session. */
export function commitLaneReason(): string {
	return "commit refuses in a dispatched lane — lanes never land code; the parent session applies the patch and lands it through this gate";
}

/** commit's own-disclosure refusal — the caller's line the injected trailers would double. */
export function commitOwnDisclosureReason(found: string, id: Identity): string {
	return [
		`the commit message carries its own AI-assistance disclosure — ${found} — and the tool injects its own (${trailerLines(id).map((t) => `"${t}"`).join(", ")})`,
		"drop the line: a message carrying both lands the footnote twice",
	].join("\n");
}

/** draft's assistance conflict — the param and the body's own section contradict. */
export function assistanceConflictReason(): string {
	return "body already carries an AI-assistance section — put the text inside it or drop the assistance param";
}

export function commitUnapprovedHeadlessReason(): string {
	return "refused: no approval covers this commit (no standing allow for this repo, no session approval, no UI for a dialog). Ask the user, or add a standingAllows entry in pi-kit.json.";
}

// --- post ---------------------------------------------------------------------------------------

/** post's lane refusal — presenting and posting stay with the parent session. */
export function postLaneReason(): string {
	return "post refuses in a dispatched lane — the parent session presents the text, takes the approval, and posts";
}

/** post's target-repo refusal — the fork checkout's push remote names the fork, not the PR target. */
export function postRepoUnresolvedReason(): string {
	return "could not resolve the target repo — pass repo ('owner/name'); a fork checkout's own remote names the fork, and cross-repo posts (fork→upstream) always name the target";
}

/** post's commit lookup refusal (kind reply, before the approval dialog) — the addressed commit did not resolve under the target. */
export function postCommitUnresolvedReason(commit: string, target: string, exitCode: number, stderr: string, stdout: string): string {
	const parts = [`commit '${commit}' did not resolve under ${target} (gh api exit ${exitCode}): ${(stderr.trim() || stdout.trim()).slice(0, 300)}`];
	const body = githubErrorMessage(stdout);
	if (body !== undefined) parts.push(`GitHub: ${body.slice(0, 500)}`);
	parts.push("An addressed reply links the commit as it exists in the target repo; pass its sha there (git rev-parse <short> in a checkout that has it gives the full one).");
	return parts.join("\n");
}

/** post's PR-body refusal — draft is the composer that guarantees the disclosure. */
export function postPrNoAssistanceReason(): string {
	return "the PR body carries no AI-assistance section — draft composes and checks it; run draft (it appends or requires the section), then post the checked body";
}

/** post's diffed-anchor refusal (kind review, before the approval dialog) — GitHub threads diffed files only. */
export function postAnchorOutsideDiffReason(anchors: string[]): string {
	const what = anchors.length === 1 ? `comment on '${anchors[0]}' anchors` : `comments on ${anchors.map((a) => `'${a}'`).join(", ")} anchor`;
	return `${what} outside the diff — GitHub threads diffed files only; anchor on the nearest diffed line (file/line) and pass cites for the finding's own location`;
}

/** post's no-diffed-line refusal (kind review, before the approval dialog) — a file whose every hunk line is a removal (deleted, or trimmed) has no line to thread. */
export function postAnchorDeletedReason(anchors: string[]): string {
	const what = anchors.length === 1 ? `comment on '${anchors[0]}' anchors` : `comments on ${anchors.map((a) => `'${a}'`).join(", ")} anchor`;
	return `${what} in a file with no diffed line to thread — its changes are removals only; anchor in a diffed file and pass cites for the finding's own location`;
}

/** The review's threads as the dialog and the result list them — the first five, each moved thread naming the line it was requested at. */
export function postThreadAnchors(threads: PostComment[], moved: AnchorMove[]): string {
	const anchors = threads.slice(0, 5).map((c, i) => {
		const from = moved.find((m) => m.index === i)?.from;
		return `${c.file}:${c.line}${from === undefined ? "" : ` (was :${from})`}`;
	});
	return anchors.join(", ") + (threads.length > 5 ? ", …" : "");
}

/** The post dialog — target and what submits, capped (the full texts live in the conversation). */
export function postDialogBody(target: string, submitted: string): string {
	return fitLines(["pi-kit: post to GitHub?", target, submitted], DIALOG_MAX_ROWS).join("\n");
}

export function postBody(kind: string, target: string, url: string, submitted: string, approvalSource: string): string {
	return [`posted ${kind} → ${target}`, url, `submitted: ${submitted}`, `approval: ${approvalSource}`].join("\n");
}

/** post's gh call failure — gh's status line, GitHub's error body when it carried one (gh prints it to stdout), and the anchor remedy when a threaded review came back HTTP 4xx. */
export function postGhFailedReason(method: string, path: string, exitCode: number, stderr: string, stdout: string, threads: number): string {
	const parts = [`gh api ${method} ${path} failed (exit ${exitCode}): ${(stderr.trim() || stdout.trim()).slice(0, 300)}`];
	const body = githubErrorMessage(stdout);
	if (body !== undefined) parts.push(`GitHub: ${body.slice(0, 500)}`);
	if (threads > 0 && /HTTP 4\d\d/.test(stderr)) {
		parts.push(
			"Threads anchor on the PR diff's right-side lines at its current head: commits landed since the pre-check, or a file whose patch the files endpoint omits (binary, oversized, a pure rename — never line-checked), leave a line GitHub will not thread. Re-run post (the pre-check re-fetches the diff) or anchor on a diffed line and pass cites.",
		);
	}
	return parts.join("\n");
}

export function commitDivergedBody(bound: string, landed: string): string {
	return (
		`commit landed, bind diverged — a hook mutated the index mid-commit (bound ${bound.slice(0, 12)}, landed ${landed.slice(0, 12)}). ` +
		"Re-review the landed diff and re-bind (a bash amend refuses like every bash commit — the tool is the route). The bind row is NOT spent; no log-verified commit is recorded."
	);
}

export function commitBody(sha: string, approvalSource: string, bindSource: string, bindSpent: boolean, hookOutput: string, stat: string, message: string): string {
	return [
		`commit ${sha} (verified in the log)`,
		`approval: ${approvalSource}`,
		`bind: ${bindSource}${bindSpent ? " — row spent" : ""}`,
		`hooks: ${hookOutput === "" ? "(no output)" : hookOutput}`,
		`diff stat:\n${stat}`,
		`message:\n${message}`,
		commitNextHint(),
	].join("\n\n");
}

export function draftBody(file: string, compare: string, base: string, head: string, commits: string, body: string): string {
	return [
		`draft written: ${file} (overwrite is the update path after new commits land)`,
		`compare: ${compare}`,
		`base ${base} → head ${head}`,
		commits.trim() === "" ? "(no commits in range)" : `landed commits:\n${commits.trim()}`,
		`body:\n\n${body}`,
		draftNextHint(),
	].join("\n\n");
}

export function templateMissingReason(templatePath: string, missing: string[]): string {
	return `the repo's PR template (${templatePath}) pins headings the body lacks: ${missing.join(" | ")}. Fill the template — it is the envelope; re-run with the completed body.`;
}

export function unparseableRemoteReason(url: string, base: string, head: string, file: string): string {
	return `push remote '${url}' is not a parseable GitHub remote — no compare URL can be derived. Manual path: open ${url}/compare/${base}...${head} in a browser (the draft file is written at ${file}; only the URL is missing).`;
}

export function draftKeptNote(file: string): string {
	return `(the draft file is written at ${file} — open the PR by hand from it)`;
}

// --- session titles -------------------------------------------------------------------------

/** The notify line when a session stays unnamed — the reason names the fix (docs/api.md, Session titles). */
export function sessionTitleFailedNotice(reason: string): string {
	return `pi-kit: session title not set — ${reason}`;
}

/** The startup notify line for a soft section its config turned off — the diagnostic names the fix (docs/api.md, Configuration). */
export function sectionOffNotice(section: SoftSection, message: string): string {
	const label: Record<SoftSection, string> = { sessionTitle: "session titler", btw: "/btw" };
	return `pi-kit: ${label[section]} off — ${message}`;
}

// --- /continue ---------------------------------------------------------------------------------

/** The confirm before resuming a dangling tail — the interrupted calls are listed because the model may run them again. */
export function continueConfirmTitle(): string {
	return "pi-kit: resume the interrupted run?";
}

/** The confirm's body: the intro, the unanswered calls within the budget, the closing line — the intro and the closing always show. */
export function continueConfirmBody(calls: string): string {
	const lines = calls === "" ? [] : calls.split("\n");
	return ["The last run stopped with these tool calls unanswered — interrupted mid-run, or cut at the output limit before they ran — so no result exists for them:", ...fitLines(lines, DIALOG_MAX_ROWS - 3), "", "Continuing tells the model they produced no result — it may run them again."].join("\n");
}
