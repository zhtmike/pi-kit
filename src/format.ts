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
import {
	CONTEXT_LINES,
	FAILURE_LINES_CAP,
	LOG_HINT_CAP,
	LINE_CLIP_CHARS,
	OUTPUT_CAP_BYTES,
	TAIL_LINES,
	buildPageUrl,
	buildkiteCall,
	didNotPass,
	shortForm,
	type JobRecord,
	type JobsResult,
	type LogResult,
	type Outcome,
	type RenderedLine,
	type ViewSection,
	type LogView,
} from "./buildkite.ts";

/** Wrap one chained next-step hint — appended to a result only when the step is real for the caller. */
export function nextHint(text: string): string {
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
		: nextHint("run the granted ops — they proceed without a dialog");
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

/** The bind check could not run — name the real cause instead of reporting a missing bind. */
export function postBindCheckFailedReason(file: string, detail: string): string {
	return `gh post refused — --body-file ${file} could not be bind-checked: ${detail}`;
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
	const head = `recorded: ${actions.join(", ")} approved for this session ("${source}") — coverage stays in force on this branch (quit, resume, and fork keep it).`;
	if (uncovered.length === 0) return `${head} Every gate is covered.\n${nextHint("run — every gate action is covered")}`;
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

/** post's draft-state no-op — the PR already holds the requested draft state. */
export function postPrDraftNoopReason(number: number, draft: boolean): string {
	return draft
		? `PR #${number} is already a draft — nothing to convert; no post needed`
		: `PR #${number} is already ready for review — nothing to convert; no post needed`;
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

const SOFT_SECTION_LABEL: Record<SoftSection, string> = { sessionTitle: "session titler", btw: "/btw" };

/** The notify line when a session stays unnamed — the reason names the fix (docs/api.md, Session titles). */
export function sessionTitleFailedNotice(reason: string): string {
	return `pi-kit: session title not set — ${reason}`;
}

/** The notify line when a soft section's background call spent tokens the session could not book — the answer or title itself is unaffected. */
export function usageFailedNotice(section: SoftSection, reason: string): string {
	return `pi-kit: ${SOFT_SECTION_LABEL[section]} usage not booked — ${reason}`;
}

/** The startup notify line for a soft section its config turned off — the diagnostic names the fix (docs/api.md, Configuration). */
export function sectionOffNotice(section: SoftSection, message: string): string {
	return `pi-kit: ${SOFT_SECTION_LABEL[section]} off — ${message}`;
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

// --- buildkite ---------------------------------------------------------------------------------

/** Stands in for a value the record does not carry. */
const MISSING = "—";

function fmtTime(iso: string | null): string {
	return iso === null ? MISSING : iso.replace("T", " ").replace(/\.\d+Z$/, "Z");
}

/** `1h2m3s` / `2m3s` / `3s` between two ISO timestamps; null when either is missing or the span is negative. */
function fmtDuration(from: string | null, to: string | null): string | null {
	if (from === null || to === null) return null;
	const ms = Date.parse(to) - Date.parse(from);
	if (!Number.isFinite(ms) || ms < 0) return null;
	const s = Math.round(ms / 1000);
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const sec = s % 60;
	return h > 0 ? `${h}h${m}m${sec}s` : m > 0 ? `${m}m${sec}s` : `${sec}s`;
}

/** A multi-line field as one line: whitespace collapsed, clipped, the lines left out counted. */
function oneLine(text: string, maxChars: number): string {
	const lines = text.split("\n");
	const head = clipLine(lines[0] ?? "", maxChars);
	return lines.length === 1 ? head : `${head} (+${lines.length - 1} more lines)`;
}

const exitText = (j: JobRecord): string => `exit ${j.exitStatus === null ? MISSING : j.exitStatus}`;

/**
 * The outcome in plain words; a job that errored before running carries its error text — the first line of it,
 * once per distinct first line, later jobs referring to the first. The line is compared with the job's own id
 * masked out, since Buildkite's agent-stack errors quote the job they name.
 */
function outcomeText(o: Outcome, j: JobRecord, seen?: Map<string, number>, number = 0): string {
	switch (o.kind) {
		case "passed":
			return "passed";
		case "failed":
			return "failed";
		case "soft-failed":
			return "soft-failed (the build still passed)";
		case "timed-out":
			return "timed out";
		case "canceled":
			return "canceled";
		case "never-ran":
			return "never ran — an upstream job failed";
		case "errored-before-running": {
			if (j.stackErrorDetail === null) return "errored before running";
			const key = j.stackErrorDetail.split("\n")[0]!.split(j.id).join("<id>");
			const first = seen?.get(key);
			if (first !== undefined) return `errored before running — the same error as job ${first}`;
			seen?.set(key, number);
			return `errored before running — ${oneLine(j.stackErrorDetail, 300)}`;
		}
		case "in-flight":
			return `in flight (${o.state})`;
		case "unknown":
			return `unknown state ${o.state}`;
	}
}

/** The job's timing: start → end (the finish, the timeout or the cancel), the duration in brackets. */
function timingText(j: JobRecord): string {
	if (j.startedAt === null) return "never started";
	const end = j.finishedAt ?? j.timedOutAt ?? j.canceledAt;
	const dur = fmtDuration(j.startedAt, end);
	return `${fmtTime(j.startedAt)} → ${fmtTime(end)}${dur === null ? "" : ` (${dur})`}`;
}

/** The build's one line: short form, state, branch, commit, pull request, start and finish. */
function buildLine(r: JobsResult): string {
	const s = r.summary;
	const dur = fmtDuration(s.startedAt, s.finishedAt);
	return `${shortForm(r.target)} — ${[
		`state ${s.state}`,
		s.branch === null ? null : `branch ${s.branch}`,
		s.commit === null ? null : `commit ${s.commit}`,
		s.pullRequest === null ? null : `pull request ${s.pullRequest}`,
		`started ${fmtTime(s.startedAt)}`,
		`finished ${fmtTime(s.finishedAt)}${dur === null ? "" : ` (${dur})`}`,
	]
		.filter((x) => x !== null)
		.join(" · ")}`;
}

const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

const utf8 = new TextEncoder();
const bytesOf = (s: string): number => utf8.encode(s).length;

/** `jobs` — the build's line, a not-run build's reason, the counts, then every job that did not pass, in flight or unknown; the hint names the log calls. */
export function buildkiteJobsBody(r: JobsResult): string {
	const c = r.counts;
	const lines: string[] = [];
	if (c.unknown > 0) lines.push(`${c.unknown === 1 ? "1 job has an unrecognized state" : `${c.unknown} jobs have unrecognized states`} — listed below as unknown, never counted as passed or in flight`);
	lines.push(buildLine(r));
	if (r.summary.state === "not_run") lines.push(`the build did not run — ${r.summary.notRunReason ?? "Buildkite gave no reason"}`);
	lines.push(`jobs, counted from the build's job records rather than Buildkite's summary: ${c.passed} passed · ${c.didNotPass} did not pass · ${c.inFlight} in flight · ${c.unknown} unknown · ${c.superseded} superseded attempts not listed`);
	if (r.hasNextPage) lines.push("further pages of jobs exist and were not read — the paging parameter is unknown, so the counts and the list may be incomplete");
	if (r.listed.length === 0) {
		lines.push("every job passed — no job to list");
	} else {
		lines.push(`jobs that did not pass, are in flight or are unknown, in build order (${r.listed.length}):`);
		const seen = new Map<string, number>();
		let budget = OUTPUT_CAP_BYTES - bytesOf(lines.join("\n")) - 2048; // the hint's allowance
		r.listed.forEach((l, i) => {
			if (budget <= 0) return;
			const j = l.record;
			const line = `${i + 1}. ${j.name} — ${outcomeText(l.outcome, j, seen, i + 1)} · ${exitText(j)} · agent ${j.agentName ?? MISSING} · ${timingText(j)} · job ${j.id}`;
			const cost = bytesOf(line) + 1;
			if (cost > budget) {
				lines.push(`… and ${r.listed.length - i} more listed jobs not shown — the output cap of ${OUTPUT_CAP_BYTES / 1024} kB was reached; the build page ${buildPageUrl(r.target)} lists them`);
				budget = 0;
				return;
			}
			lines.push(line);
			budget -= cost;
		});
	}
	const hint = buildkiteJobsHint(r);
	return lines.join("\n") + (hint === null ? "" : `\n${nextHint(hint)}`);
}

/** `jobs`' next step: the default-view `log` call for each job that did not pass and started (at most LOG_HINT_CAP), the repeat call on a running build; none when nothing is left to read. */
function buildkiteJobsHint(r: JobsResult): string | null {
	const short = shortForm(r.target);
	const parts: string[] = [];
	const readable = r.listed.filter((l) => didNotPass(l.outcome) && l.record.startedAt !== null);
	const notStarted = r.listed.filter((l) => didNotPass(l.outcome) && l.record.startedAt === null).length;
	if (readable.length > 0) {
		const calls = readable.slice(0, LOG_HINT_CAP).map((l) => buildkiteCall({ build: short, action: "log", job: l.record.id }));
		parts.push(calls.join("; ") + (readable.length > LOG_HINT_CAP ? ` — and ${readable.length - LOG_HINT_CAP} more listed jobs have a log: the same call with their ids above or on the build page` : ""));
	}
	if (readable.length === 0 && notStarted > 0) {
		parts.push(`none of the ${plural(notStarted, "listed job")} that did not pass started, so none has a log to read — the build page ${buildPageUrl(r.target)} shows Buildkite's own view`);
	}
	if (r.inFlight) parts.push(`${buildkiteCall({ build: short, action: "jobs" })} — the build is in flight (state ${r.summary.state}); call again to re-read`);
	return parts.length === 0 ? null : parts.join("; ");
}

/** Cut at LINE_CLIP_CHARS code points without splitting a surrogate pair; `clipped` tells which. */
function clipLogLine(text: string): { text: string; clipped: boolean } {
	if (text.length <= LINE_CLIP_CHARS) return { text, clipped: false };
	let cut = text.slice(0, LINE_CLIP_CHARS);
	const last = cut.charCodeAt(cut.length - 1);
	if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
	return { text: `${cut}…`, clipped: true };
}

/** A section as printed: its title, its blocks, and the note that stands in for the title when nothing is left to print — a view that selected nothing says so. */
interface TitledSection {
	title: string;
	blocks: RenderedLine[][];
	note?: string;
}

/** A section's printed lines under its drop, in line order: a context line two kept blocks share prints once, and a line that is one block's context and the next block's selection prints selected. */
function sectionLines(s: { blocks: RenderedLine[][] }, dropN: number): RenderedLine[] {
	const byN = new Map<number, RenderedLine>();
	for (const block of s.blocks.slice(dropN)) {
		for (const l of block) {
			const prev = byN.get(l.n);
			if (prev === undefined || (l.selected && !prev.selected)) byN.set(l.n, l);
		}
	}
	return [...byN.values()].sort((a, b) => a.n - b.n);
}

/** Every printed line across the sections — the clip count is taken over these. */
function keptLines(sections: readonly { blocks: RenderedLine[][] }[], drop: readonly number[]): RenderedLine[] {
	return sections.flatMap((s, k) => sectionLines(s, drop[k] ?? 0));
}

/** The sections as text under their titles, each line numbered to the widest number, selected lines marked `>`; a section with nothing to print shows its note alone. */
function renderSections(sections: readonly TitledSection[], drop: readonly number[]): string {
	const per = sections.map((s, k) => sectionLines(s, drop[k] ?? 0));
	const width = String(Math.max(1, ...per.flat().map((l) => l.n))).length;
	const lines: string[] = [];
	sections.forEach((s, k) => {
		const kept = per[k]!;
		if (kept.length === 0) {
			if (s.note !== undefined) lines.push(s.note);
			return;
		}
		lines.push(`${s.title}:`);
		for (const l of kept) lines.push(`${l.selected ? ">" : " "} ${String(l.n).padStart(width)}: ${clipLogLine(l.text).text}${l.repeat > 1 ? ` ×${l.repeat}` : ""}`);
	});
	return lines.join("\n");
}

/** How many of the kept lines the clip cuts. */
const clippedCount = (kept: readonly RenderedLine[]): number => kept.filter((l) => l.text.length > LINE_CLIP_CHARS).length;

/** The rule the default view applied, named by its classes — the excerpt reads as a heuristic; docs/api.md lists the words. */
function viewText(v: LogView): string {
	const collapse = `×N = repeated N times; lines differing only in numbers, quoted text or long hex runs count as one`;
	switch (v.kind) {
		case "failure":
			return `failure-looking lines by heuristic — an uppercase verdict at a line's start or end, a Traceback or E-line, a raised exception name, an …Error: message, or a crash or timeout word; a passing verdict first disqualifies. Newest ${FAILURE_LINES_CAP} distinct (${collapse}), ${CONTEXT_LINES} line of context each; then the last ${TAIL_LINES} lines`;
		case "match":
			return `lines matching the regular expression "${v.pattern}" — the newest ${FAILURE_LINES_CAP} distinct (${collapse}), numbered`;
		case "tail":
			return `the last ${v.qualified} lines, numbered`;
	}
}

function titledSections(v: LogView, drop: readonly number[], clipped: number): TitledSection[] {
	const droppedByOutput = drop.reduce((a, b) => a + b, 0);
	const cap = (dropped: number, byOutput: number): string => (dropped > 0 ? `, ${dropped} oldest dropped by the cap of ${FAILURE_LINES_CAP}` : "") + (byOutput > 0 ? `, ${byOutput} more dropped to fit the output cap of ${OUTPUT_CAP_BYTES / 1024} kB` : "");
	const clip = clipped > 0 ? `; ${clipped} printed line${clipped === 1 ? "" : "s"} clipped at ${LINE_CLIP_CHARS} chars` : "";
	const kept = v.distinct - v.droppedByCap;
	switch (v.kind) {
		case "failure": {
			const tailCount = v.sections[1]?.blocks.reduce((n, b) => n + b.length, 0) ?? 0;
			return [
				{
					title: `failure-looking lines — ${plural(kept, "distinct line")} of ${plural(v.qualified, "line")}${cap(v.droppedByCap, droppedByOutput)}${clip}`,
					blocks: v.sections[0]!.blocks,
					note: "no failure-looking line under the rule — the view is the tail alone",
				},
				{ title: `last ${tailCount} lines of the log${(drop[1] ?? 0) > 0 ? ` (${drop[1]} dropped to fit the output cap)` : ""}`, blocks: v.sections[1]!.blocks },
			];
		}
		case "match":
			return [
				{
					title: `matches of "${v.pattern}" — ${plural(kept, "distinct line")} of ${plural(v.qualified, "line")}${cap(v.droppedByCap, droppedByOutput)}${clip}`,
					blocks: v.sections[0]!.blocks,
					note: `no line matches "${v.pattern}"`,
				},
			];
		case "tail":
			return [{ title: `last ${v.qualified} lines of the log${(drop[0] ?? 0) > 0 ? ` — ${drop[0]} oldest dropped to fit the output cap of ${OUTPUT_CAP_BYTES / 1024} kB` : ""}${clip}`, blocks: v.sections[0]!.blocks }];
	}
}

/** `log` — the job's header (name, id, outcome, command, agent, exit status, bytes, lines), the view applied, then the excerpt under the output cap. */
export function buildkiteLogBody(r: LogResult): string {
	const j = r.job.record;
	const short = shortForm(r.target);
	if (r.kind === "not-started") {
		const head = `${short} · job ${j.name} · id ${j.id} — ${outcomeText(r.job.outcome, j)} · ${exitText(j)}`;
		return `${head}\nthe job never started (started_at is null), so there is no log to read\n${nextHint(`${buildkiteCall({ build: short, action: "jobs" })} lists the build's jobs — this one has no log`)}`;
	}
	const lines: string[] = [
		`${short} · job ${j.name} · id ${j.id} — ${outcomeText(r.job.outcome, j)} · ${exitText(j)} · agent ${j.agentName ?? MISSING} · ${timingText(j)}`,
	];
	if (j.command !== null) lines.push(`command: ${oneLine(j.command, 160)}`);
	lines.push(`log: ${r.bytes.toLocaleString("en-US")} bytes · ${plural(r.lines.length, "line")} (a trailing empty line counted) · timestamps and escape sequences removed`);
	if (r.hasNextPage) lines.push("further pages of jobs exist and were not read — the paging parameter is unknown");
	const head = lines.join("\n");
	const matchSkeleton = buildkiteCall({ build: short, action: "log", job: j.id, match: "<pattern>" });
	const jobsCall = buildkiteCall({ build: short, action: "jobs" });
	if (r.lines.length === 0) {
		return `${head}\nthe log is empty — the job started but wrote nothing\n${nextHint(`${jobsCall} lists the build's other jobs`)}`;
	}
	const viewLine = `view: ${viewText(r.view)}`;
	const budget = OUTPUT_CAP_BYTES - bytesOf(head) - bytesOf(viewLine) - 1024; // the hint's allowance
	const drop = r.view.sections.map(() => 0);
	const render = (d: readonly number[]): string => renderSections(titledSections(r.view, d, clippedCount(keptLines(r.view.sections, d))), d);
	// The output cap, section by section: the oldest blocks go first, and the smallest drop that fits is found by
	// bisection — past the first drop the rendered size only falls, so a `tail` of forty thousand lines costs a few renders.
	for (let k = 0; k < r.view.sections.length && bytesOf(render(drop)) > budget; k++) {
		let lo = 0;
		let hi = r.view.sections[k]!.blocks.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			drop[k] = mid;
			if (bytesOf(render(drop)) <= budget) hi = mid;
			else lo = mid + 1;
		}
		drop[k] = lo;
	}
	const droppedByOutput = drop.reduce((a, b) => a + b, 0);
	const hint = buildkiteLogHint(r, droppedByOutput, matchSkeleton, jobsCall);
	return [head, viewLine, render(drop), nextHint(hint)].join("\n");
}

/** `log`'s next step: how to continue past a cap (a narrower `match` — the pattern is the reader's), or what the log cannot show. */
function buildkiteLogHint(r: Extract<LogResult, { kind: "view" }>, droppedByOutput: number, matchSkeleton: string, jobsCall: string): string {
	const v = r.view;
	const dropped = v.droppedByCap + droppedByOutput;
	if (v.kind === "failure" && v.qualified === 0) return `${matchSkeleton} — no failure-looking line under the rule; a pattern of your own reaches this pipeline's lines`;
	if (v.kind === "match" && v.qualified === 0) return `${matchSkeleton} — nothing matched; widen the pattern`;
	if (dropped > 0) return `${matchSkeleton} — ${dropped} oldest line${dropped === 1 ? "" : "s"} dropped; a match pattern reaches lines within the cap (no parameter raises a cap)`;
	return `${matchSkeleton} narrows to one pattern; ${jobsCall} lists the build's other jobs`;
}
