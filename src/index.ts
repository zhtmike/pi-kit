/**
 * pi-kit — personal hard-boundary tools for the pi coding agent (README.md).
 * One glue entry over pure src/ modules: the checkout claim (one live session
 * per git work tree), the git/gh approval floor (tier table in classify.ts),
 * the review-surface scaffolds (envelopes.ts), and the session titler
 * (title.ts — one background model call names a session from its first
 * prompt), and the Buildkite build reader (buildkite.ts — anonymous reads of
 * a public build's jobs and logs, the one network call pi-kit makes itself).
 * The claim floor registers FIRST — its block short-circuits before
 * any ask dialog. Human-facing text lives in format.ts; schema descriptions
 * stay lean (purpose, skeleton, non-inferable semantics, warnings) —
 * mechanics ride runtime refusals and the `[next: …]` result hints.
 */

import * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import * as path from "node:path";
import { Type } from "typebox";
import type { Api, AssistantMessage, Model, Usage } from "@earendil-works/pi-ai";
import { defineTool, isToolCallEventType, type AgentToolResult, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfig, standingCovers, type BtwConfig, type LoadedConfig, type PiKitConfig, type SessionTitleConfig } from "./config.ts";
import { classifyCommand } from "./classify.ts";
import { ALL_ACTIONS, actionOfShape, foldGrants, isApprovalAction, refuseCovered, type ApprovalAction } from "./approvals.ts";
import { commitDisclosure, commitMessage, identityFrom } from "./identity.ts";
import { usageRecordFor, type UsageRecord } from "./usage.ts";
import { findBind, recordBinds, sha256File, spendBind } from "./binds.ts";
import { ensureClaimAt, selfOf } from "./claimrun.ts";
import {
	defaultBase,
	gitRootOf,
	headBranch,
	isTracked,
	logRange,
	repoIdentity,
	piDirIgnored,
	pushRemoteUrl,
	resolvePushTarget,
	writeTree,
	type ExecFn,
} from "./githelp.ts";
import { checkDraft, isGithubHost, parseRemoteUrl, readTemplate } from "./envelopes.ts";
import { anchorsOutsideDiff, checkPrBody, parseCommitUrl, parseDiffedFiles, parsePostUrl, parsePullRef, parsePullState, postRequest, settleAnchors, validatePost, type AnchorMove, type PostComment, type PostParams } from "./post.ts";
import { setStatusPart, bindStatusSink } from "./status.ts";
import { atProcessExit, readStamp, stampPath, unlinkIfOurs } from "./stamp.ts";
import { cleanTitle, firstUserPrompt, resolveTitleModel, titleRequest } from "./title.ts";
import { BTW_LOADING, BTW_WIDGET_KEY, PROBES, PROBE_MAX_BUFFER, PROBE_NAMES, PROBE_TIMEOUT_MS, answerText, btwFailureLine, btwRequest, btwWidgetLines, createInFlightSlot, createTracker, probeText, sessionSnapshot, type InFlightSlot, type InFlightStatus, type InFlightTracker, type ProbeStep, type StepResult } from "./btw.ts";
import { classifyTail, continueDecision, danglingCallsLine } from "./tail.ts";
import { readBuild, shortForm, type HttpFailure, type HttpFn, type HttpResponse } from "./buildkite.ts";
import { expandShellPath, slugify, UNEXPANDED_RE } from "./util.ts";
import * as F from "./format.ts";

const APPROVAL_ENTRY = "pi-kit-approvals";
/** Every approval dialog is a permission request: program-status terminals (OSC 7501) show it as one, not as a question. */
const PERMISSION_DIALOG = { blockedKind: "permission" } as const;

/**
 * `Type.Unsafe` keeps the literal-union typing that `defineTool`'s TypeBox inference reads;
 * the emitted `{ type: "string", enum: [...] }` matches pi-ai's `StringEnum`.
 */
function stringEnum<T extends readonly string[]>(values: T, options?: { description?: string }) {
	return Type.Unsafe<T[number]>({ type: "string", enum: [...values], ...(options?.description ? { description: options.description } : {}) });
}

function ok(text: string, details: any = {}): AgentToolResult {
	return { content: [{ type: "text", text }], details };
}

/**
 * The init fence: block everything gated naming the error, then
 * abort — ctx.shutdown() in TUI/RPC (deferred until idle; the handler is the
 * fence meanwhile), process.exit(1) in print/JSON (the runner's default
 * shutdown handler is empty; buffered stdout may be lost — accepted). The TUI
 * only acts on that shutdown after a run settles, so the reason is shown at
 * start — a required key missing on first launch must not read as a hang.
 */
function fenceOff(pi: ExtensionAPI, msg: string): void {
	const reason = `pi-kit config is invalid — ${msg}. Fix the file and restart; every gated operation blocks until then.`;
	pi.on("tool_call", async () => ({ block: true, reason }));
	pi.on("session_start", (_event, ctx) => {
		if (ctx.hasUI) ctx.ui.notify(reason, "error");
		if (ctx.mode === "tui" || ctx.mode === "rpc") ctx.shutdown();
		else process.exit(1);
	});
}

export default function (pi: ExtensionAPI) {
	let loaded: LoadedConfig;
	try {
		loaded = loadConfig();
	} catch (e) {
		return fenceOff(pi, (e as Error).message);
	}
	const cfg = loaded.config;
	let currentSid = ""; // for best-effort quit hygiene outside event contexts

	const exec: ExecFn = (cmd, args, opts = {}) => pi.exec(cmd, args, opts);
	/** Expand a claim target as the shell would; null marks unexpanded residue (block loudly). */
	const resolveTarget = (raw: string): string | null => {
		const ex = expandShellPath(raw, homedir(), process.env);
		return UNEXPANDED_RE.test(ex) ? null : path.resolve(ex);
	};
	/** A gated tool call's repo: targetDir when given (expanded, or a loud block), else the session cwd. */
	const targetOrCwd = (raw: string | undefined, fallback: string): string => {
		if (raw === undefined) return fallback;
		const t = resolveTarget(raw);
		if (t === null) throw new Error(F.unexpandedTargetReason(raw));
		return t;
	};
	let root: string | null = null; // this process's tree, resolved lazily

	const treeOf = async (dir: string): Promise<string | null> => {
		if (root !== null && path.resolve(dir) === process.cwd()) return root;
		const r = await gitRootOf(exec, dir);
		if (r !== null && path.resolve(dir) === process.cwd()) root = r;
		return r;
	};

	// --- session approvals ------------------------------------------------------------

	let grants = new Set<ApprovalAction>();
	const allowedVia = new Map<string, string>(); // toolCallId → approval source (result annotation)

	/** Lanes carry the dispatch child marker; nothing else gets recorded-from. */
	const childMarker = (): boolean => process.env.PI_MINIMAL_DISPATCH_CHILD === "1";

	/** Record a grant entry; the failure message returns for the caller to fail loud at the point of failure. */
	function recordEntry(data: { granted?: ApprovalAction[]; source?: string }): string | undefined {
		try {
			pi.appendEntry(APPROVAL_ENTRY, data);
			return undefined;
		} catch (e) {
			return (e as Error).message;
		}
	}

	function approvalFooter(): void {
		setStatusPart("gate", grants.size > 0 ? F.gateApprovedLabel([...grants]) : undefined);
	}

	// Recognition is the session agent's judgment — the `approve` tool records
	// what it judged granted (TUI-channel only); no phrase matcher runs on input.

	pi.on("session_start", (_event, ctx) => {
		currentSid = ctx.sessionManager.getSessionId() ?? "";
		bindStatusSink((line) => ctx.ui.setStatus("pi-kit", line));
		// In-memory state rebuilds from the active branch at every session_start and after /tree —
		// grants recorded there stay; quit and fork keep them.
		grants = foldGrants(ctx.sessionManager.getBranch(), APPROVAL_ENTRY);
		if (root === null) treeOf(process.cwd()).catch(() => {});
		approvalFooter();
	});

	pi.on("session_tree", (_event, ctx) => {
		// /tree moves the leaf: grants follow the branch now in force, footer included.
		grants = foldGrants(ctx.sessionManager.getBranch(), APPROVAL_ENTRY);
		approvalFooter();
	});
	pi.on("session_shutdown", (event) => {
		// Only quit unlinks — reload/new/resume/fork keep the tree the returning process occupies.
		if (event.reason !== "quit") return;
		unlinkIfOursNow();
	});
	atProcessExit(unlinkIfOursNow);

	function unlinkIfOursNow(): void {
		unlinkIfOurs(root ?? process.cwd(), selfOf(currentSid));
	}

	// --- the claim floor (registered FIRST — its block short-circuits before any ask dialog) ---

	pi.on("tool_call", async (event, ctx) => {
		if (isToolCallEventType("edit", event) || isToolCallEventType("write", event)) {
			// Resolve through symlinks — the whole target, final component included:
			// an edit under a symlinked install lands in the source repo's tree.
			const raw = path.resolve(event.input.path);
			let target = raw;
			let dir = path.dirname(raw);
			try {
				target = fs.realpathSync(raw);
				dir = path.dirname(target);
			} catch {
				try {
					dir = fs.realpathSync(dir);
					target = path.join(dir, path.basename(raw)); // new file: rejoin under the resolved dir
				} catch {
					return; // unreadable path — not ours to gate
				}
			}
			const treeRoot = await treeOf(dir);
			if (treeRoot === null) return; // non-git trees are ungated
			const rel = path.relative(treeRoot, target);
			const relPath = rel.split(path.sep).join("/");
			if (relPath === ".pi/OWNER.json") return { block: true, reason: F.ownerStampReason() };
			if (relPath === ".pi/REVIEW_BINDS.json") return { block: true, reason: F.bindsFileReason() };
			if (relPath === ".pi" || relPath.startsWith(".pi/")) return; // every other .pi/** path passes
			if (!(await isTracked(exec, treeRoot, relPath))) return; // untracked writes are not seen
			const sid = ctx.sessionManager.getSessionId() ?? "";
			const r = await ensureClaimAt(exec, dir, sid);
			return r.ok ? undefined : { block: true, reason: r.reason };
		}

		if (isToolCallEventType("bash", event)) {
			const c = classifyCommand(event.input.command);
			// Gated rows (ask) create-or-block the claim before the dialog;
			// allow-tier and refuse shapes pass to the git/gh floor (or run ungated).
			if (c.tier === "ask") {
				const dir = c.targetDir === undefined ? ctx.cwd ?? process.cwd() : resolveTarget(c.targetDir);
				if (dir === null) return { block: true, reason: F.unexpandedTargetReason(c.targetDir!) };
				const sid = ctx.sessionManager.getSessionId() ?? "";
				// A classified git command's claim target is strict: unresolved blocks.
				const r = await ensureClaimAt(exec, dir, sid, { strict: true });
				return r.ok ? undefined : { block: true, reason: r.reason };
			}
			return;
		}
	});

	// --- the git/gh floor -------------------------------------------------------------------

	pi.on("tool_call", async (event, ctx) => {
		if (!isToolCallEventType("bash", event)) return;
		const c = classifyCommand(event.input.command);
		if (c.tier === "allow") return;
		if (c.tier === "selfmatch") return { block: true, reason: c.reason };
		if (c.tier === "refuse") {
			// The coarse all-gates grant overrides the refuse rows — explicit owner say-so, quoted and for the session.
			if (refuseCovered(grants)) {
				allowedVia.set(event.toolCallId, "session approval (destructive — refuse row)");
				return;
			}
			return { block: true, reason: `${c.reason}\n[covered by a session destructive grant — approve(actions: ["destructive"])]` };
		}

		const dir = c.targetDir === undefined ? ctx.cwd ?? process.cwd() : resolveTarget(c.targetDir);
		if (dir === null) return { block: true, reason: F.unexpandedTargetReason(c.targetDir!) };

		if (c.tier === "ask") {
			const coarse = refuseCovered(grants);
			// gh posts bind first: --body-file must point at a bound file (a covered op waives the bind — commit's bind-waive precedent).
			if (c.bodyFile !== undefined) {
				if (UNEXPANDED_RE.test(expandShellPath(c.bodyFile, homedir(), process.env))) {
					return { block: true, reason: `--body-file '${c.bodyFile}' did not fully expand (unset variable or unsupported form) — name the file absolutely` };
				}
				if (!coarse) {
					const bind = await checkPostBind(dir, c.bodyFile);
					if (!bind.ok) return { block: true, reason: bind.reason };
				}
			}
			// push resolves an owner; non-owner and unparseable targets refuse without a dialog (the coarse grant overrides).
			if (c.shape === "git push" && !coarse) {
				const t = await resolvePushTarget(exec, dir, c.pushArgs ?? []);
				if (t.status === "error" || t.status === "unparseable") return { block: true, reason: `git push refused — ${t.note}` };
				if (!t.github || !cfg.ownerLogins.map((l) => l.toLowerCase()).includes(t.ident.owner.toLowerCase())) {
					return {
						block: true,
						reason:
							`git push refused — remote ${t.remote} resolves to ${t.ident.owner}/${t.ident.name} on ${t.ident.host}, and the owner is not in ownerLogins [${cfg.ownerLogins.join(", ") || "empty"}]. ` +
							"Pushes go to owner-owned remotes only; ask the user to push, or extend ownerLogins in pi-kit.json.\n[covered by a session destructive grant — approve(actions: [\"destructive\"])]",
					};
				}
			}
			// Coverage: standing allow → session approval → dialog.
			const repoIdent = await repoIdentity(exec, dir);
			const action = actionOfShape(c.shape);
			if (action !== undefined && standingCovers(cfg, repoIdent, action)) {
				allowedVia.set(event.toolCallId, `standing allow (${action})`);
				return;
			}
			if (action !== undefined && grants.has(action)) {
				allowedVia.set(event.toolCallId, "session approval");
				return;
			}
			if (ctx.hasUI) {
				const options = action !== undefined ? [...F.DIALOG_CHOICES_SESSION] : [...F.DIALOG_CHOICES_ONCE_REFUSE];
				const choice = await ctx.ui.select(F.askDialogBody(event.input.command, c.reason ?? ""), options, PERMISSION_DIALOG);
				if (choice === undefined || choice === "Refuse") return { block: true, reason: F.dialogRefusedReason(event.input.command) };
				let via = "dialog (approve once)";
				if (action !== undefined && choice === "Approve for this session") {
					const fail = recordEntry({ granted: [action], source: "dialog" });
					if (fail === undefined) {
						grants.add(action);
						approvalFooter();
						via = "dialog (approved for this session)";
					} else {
						// The click covers this op only — the session record did not persist.
						via = `dialog (approve once — ${F.approvalRecordFailedReason(fail)})`;
					}
				}
				allowedVia.set(event.toolCallId, via);
				return;
			}
			const suggestion = action !== undefined ? ` Standing allow for this shape: { "repo": ${repoIdent ?? "*"}, "shapes": ["${action}"] } in pi-kit.json standingAllows.` : "";
			return { block: true, reason: F.uncoveredReason(event.input.command, suggestion) };
		}
	});

	async function checkPostBind(dir: string, file: string): Promise<{ ok: true } | { ok: false; reason: string }> {
		const rootDir = await gitRootOf(exec, dir);
		if (rootDir === null) {
			return {
				ok: false,
				reason: F.postBindCheckFailedReason(file, `${dir} is not inside a git work tree — run the gh post from inside the target repository, or post the text via the post tool`),
			};
		}
		const target = path.resolve(dir, expandShellPath(file, homedir(), process.env));
		let hash: string;
		try {
			hash = sha256File(target);
		} catch (e) {
			return { ok: false, reason: F.postBindCheckFailedReason(file, `cannot read ${target}: ${(e as Error).message} — fix the --body-file path, or post the text via the post tool`) };
		}
		try {
			return findBind(rootDir, "post", hash, "") !== undefined ? { ok: true } : { ok: false, reason: F.postBindRefusal(file) };
		} catch (e) {
			return { ok: false, reason: F.postBindCheckFailedReason(file, `the bind record under ${rootDir} is unusable: ${(e as Error).message}; fix it, or post the text via the post tool`) };
		}
	}

	pi.on("tool_result", async (event) => {
		const source = allowedVia.get(event.toolCallId);
		if (source === undefined) return;
		allowedVia.delete(event.toolCallId);
		return { content: [...event.content, { type: "text" as const, text: F.allowedViaNote(source) }] };
	});

	// --- checkout --------------------------------------------------------------------------

	const checkoutTool = defineTool({
		name: "checkout",
		label: "Checkout claim",
		description:
			"One live session per git work tree — concurrent sessions share the checkout. " +
			"Actions: status (stamp + owner liveness); claim (take the checkout; replaces only a dead owner); " +
			"worktree (the blocked-session escape: returns an existing-or-new detached worktree at <root>/.pi/worktrees/<sid>); " +
			"clean (delete exactly this session's .pi/work/s/<sid>/ scratch). " +
			"Tracked-file edits under a live foreign claim block until you claim the tree or move to a worktree.",
		parameters: Type.Object({
			action: stringEnum(["status", "claim", "worktree", "clean"] as const, { description: "What to do with the checkout claim" }),
		}),

		async execute(_id, params, _signal, _onUpdate, ctx) {
			const sid = ctx.sessionManager.getSessionId() ?? "";
			const startDir = ctx.cwd ?? process.cwd();
			const treeRoot = await gitRootOf(exec, startDir);
			if (treeRoot === null) throw new Error(`${F.notInGitTreeReason(startDir)} — the claim applies only to git trees`);
			if (params.action === "clean") {
				if (sid === "") throw new Error("clean refuses an empty session id — it deletes exactly .pi/work/s/<own sid>/, and nothing else is reachable — environment defect; report it, do not retry");
				if (!/^[A-Za-z0-9._-]+$/.test(sid)) throw new Error(`clean refuses session id '${sid}' — it must be a plain slug; the boundary is .pi/work/s/<own sid>/`);
				const dir = path.join(treeRoot, ".pi", "work", "s", sid);
				fs.rmSync(dir, { recursive: true, force: true });
				return ok(F.checkoutCleanBody(dir));
			}
			if (params.action === "worktree") {
				if (sid === "") throw new Error("worktree refuses an empty session id — nothing to key the worktree path on; the block stands — environment defect; report it, do not retry");
				if (!(await piDirIgnored(exec, treeRoot))) {
					throw new Error(F.piNotIgnoredReason(treeRoot, "worktrees live under .pi/worktrees"));
				}
				// Unborn HEAD: name the precondition, not the git fatal.
				const head = await exec("git", ["rev-parse", "--verify", "HEAD"], { cwd: treeRoot });
				if (head.code !== 0) throw new Error(F.unbornHeadReason("a detached worktree needs HEAD to exist", "worktree"));
				const wt = path.join(treeRoot, ".pi", "worktrees", sid);
				if (fs.existsSync(wt)) {
					// Sequential milestone lanes need the latest verified commit as base:
					// a clean worktree re-roots at the checkout's HEAD; a dirty one is unlanded work — returned as-is.
					const dirty = await exec("git", ["status", "--porcelain"], { cwd: wt });
					const whead = await exec("git", ["rev-parse", "--verify", "HEAD"], { cwd: wt });
					if (dirty.code === 0 && dirty.stdout.trim() === "" && whead.code === 0 && whead.stdout.trim() !== head.stdout.trim()) {
						const sync = await exec("git", ["reset", "--hard", head.stdout.trim()], { cwd: wt });
						if (sync.code !== 0) throw new Error(`worktree sync to ${head.stdout.trim().slice(0, 12)} failed at ${wt}: ${sync.stderr.trim()} — returned as-is; reset it by hand or remove the directory`);
						return ok(F.checkoutWorktreeSynced(wt, head.stdout.trim()));
					}
					return ok(F.checkoutWorktreeExists(wt));
				}
				const r = await pi.exec("git", ["worktree", "add", "--detach", wt, "HEAD"], { cwd: treeRoot, timeout: 30_000 });
				if (r.code !== 0) throw new Error(`git worktree add failed at ${treeRoot}: ${r.stderr.trim()} — the main checkout is unchanged; resolve the git state or work elsewhere.`);
				return ok(F.checkoutWorktreeCreated(wt));
			}
			if (params.action === "status") {
				const self = selfOf(sid);
				const stamp = readStamp(treeRoot);
				if (stamp === null) return ok(`no claim stamp at ${stampPath(treeRoot)} — the tree is free (the next gated op creates it); this session is ${sid}`);
				if (stamp === "malformed") return ok(`claim stamp at ${stampPath(treeRoot)} is malformed/incomplete — retained, not replaced; this session is ${sid}`);
				const rel = stamp.host !== self.host ? "foreign host (retained — its liveness cannot be probed from here)" : stamp.sid === sid ? "ours (this session holds it)" : stamp.sid === "" ? "sidless" : "another session's";
				return ok(F.checkoutStatusBody(stamp, rel, sid, { pid: self.pid, host: self.host }));
			}
			// claim
			const r = await ensureClaimAt(exec, startDir, sid);
			if (!r.ok) throw new Error(r.reason);
			return ok(F.checkoutClaimBody(r.row ?? -1, sid, treeRoot));
		},
	});
	pi.registerTool(checkoutTool);

	// --- approve ---------------------------------------------------------------------------

	const approveTool = defineTool({
		name: "approve",
		label: "Record a session approval",
		description:
			"Record that the user approved the named gated actions for this session — call it when their TUI message grants them (your judgment: a directive or an approval of the session/gate/verbs; hedges, negations, and questions are not approvals). " +
			"A blanket approval — \"all gates\", YOLO — is every action, `destructive` included. " +
			"Grants stay in force on this branch — quit, resume, and fork keep them; only a branch move drops one. The coarse `destructive` grant overrides the refuse rows and the non-owner-push refusal.",
		parameters: Type.Object({
			actions: Type.Array(stringEnum(ALL_ACTIONS as unknown as readonly string[], { description: "The actions the user approved (`destructive` — the all-gates grant — overrides the refuse rows and non-owner pushes; a blanket approval names it too)" })),
			source: Type.String({ description: "Short quote of the user's approving words (recorded in the session entry)" }),
		}),

		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (ctx.mode !== "tui" || childMarker()) throw new Error(F.approveNotTuiReason());
			if (params.actions.length === 0) throw new Error(`actions is empty — name at least one of: ${ALL_ACTIONS.join(", ")}`);
			const actions: ApprovalAction[] = [];
			for (const a of params.actions) {
				if (!isApprovalAction(a)) throw new Error(`'${a}' is not a coverable action — valid: ${ALL_ACTIONS.join(", ")}`);
				actions.push(a);
			}
			if (params.source.trim() === "") throw new Error("source quotes the user's approving words — an unquoted grant has no audit trail");
			const source = params.source.trim().replace(/^"([\s\S]*)"$/, "$1").slice(0, 120);
			const fail = recordEntry({ granted: actions, source });
			if (fail !== undefined) throw new Error(`${F.approvalRecordFailedReason(fail)} — nothing was recorded or covered; every gated op keeps asking`);
			for (const a of actions) grants.add(a);
			approvalFooter();
			return ok(F.approveBody(actions, source));
		},
	});
	pi.registerTool(approveTool);

	// --- bind ------------------------------------------------------------------------------

	const bindTool = defineTool({
		name: "bind",
		label: "Bind a fresh review",
		description:
			"Record that a fresh review ran — the record commit (kind tree) and gh posts (kind post) spend. " +
			"Tree rows never count for the spender's own session — a tree row your own session records never pays for your own commit; dispatch the reviewer lane; post rows spend for any recorded binder. Refuses at thinking off/minimal/low — a low-thinking binder reviews nothing.",
		parameters: Type.Object({
			kind: stringEnum(["tree", "post"] as const, { description: "tree: the staged index (git write-tree); post: a to-be-posted text file" }),
			path: Type.Optional(Type.String({ description: "kind post only: the file whose sha256 is bound (the --body-file of the coming gh post)" })),
			targetDir: Type.Optional(Type.String({ description: "Operate on the repo containing this path — default: the session's cwd; cross-repo sessions bind the tree they reviewed" })),
		}),

		async execute(_id, params, _signal, _onUpdate, ctx) {
			const level = ctx.thinkingLevel ?? "";
			if (level === "off" || level === "minimal" || level === "low") {
				throw new Error(`bind refuses at thinking '${level}' — a low-thinking binder reviews nothing. Re-dispatch the reviewer lane at high or maximum thinking.`);
			}
			const sid = ctx.sessionManager.getSessionId() ?? "";
			if (sid === "") throw new Error("bind refuses an empty session id — the record must name the reviewing session — environment defect; report it, do not retry");
			const startDir = targetOrCwd(params.targetDir, ctx.cwd ?? process.cwd());
			const treeRoot = await gitRootOf(exec, startDir);
			if (treeRoot === null) throw new Error(F.notInGitTreeReason(startDir));
			if (!(await piDirIgnored(exec, treeRoot))) {
				throw new Error(F.piNotIgnoredReason(treeRoot, "bind records are never created where 'git status' would show them"));
			}
			let hash: string;
			if (params.kind === "tree") {
				hash = await writeTree(exec, treeRoot);
			} else {
				if (params.path === undefined) throw new Error("kind 'post' requires 'path' — the file the coming gh post reads via --body-file");
				const p = path.resolve(startDir, params.path);
				if (!fs.existsSync(p)) throw new Error(`no such file: ${p} — write the post text, then bind it`);
				hash = sha256File(p);
			}
			const self = selfOf(sid);
			if (!recordBinds(treeRoot, self, [{ kind: params.kind, hash, sid, at: new Date().toISOString() }])) {
				throw new Error(`could not take the binds lock in ${treeRoot} — a live process holds it; retry shortly.`);
			}
			return ok(F.bindBody(params.kind, hash, sid));
		},
	});
	pi.registerTool(bindTool);

	// --- commit ----------------------------------------------------------------------------

	const commitTool = defineTool({
		name: "commit",
		label: "Commit (gated)",
		description:
			"Commit the staged diff — hooks on, identity trailers injected (the tool owns the AI-assistance disclosure: a subject, body, or trailer line carrying its own refuses), the review bind spent. " +
			"Needs a review bind for the staged tree (a pre-approved commit — standing allow or session grant — waives a missing bind), then an approval. Stage with git add first.",
		parameters: Type.Object({
			subject: Type.String({ description: "One-line subject (repo convention when one exists)" }),
			body: Type.Optional(Type.String({ description: "Body: root-cause narrative with numbers, not a diff restatement" })),
			trailers: Type.Optional(Type.Array(Type.String(), { description: "Extra trailer lines — the AI-assistance/Co-authored-by identity trailers are injected automatically, pass only the rest" })),
			targetDir: Type.Optional(Type.String({ description: "Operate on the repo containing this path — default: the session's cwd; the claim is ensured in that repo" })),
		}),

		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (childMarker()) throw new Error(F.commitLaneReason());
			const identity = identityFrom(cfg.agentName, ctx.model as any);
			const own = commitDisclosure(params, identity.agent);
			if (own !== undefined) throw new Error(F.commitOwnDisclosureReason(own, identity));
			const sid = ctx.sessionManager.getSessionId() ?? "";
			const startDir = targetOrCwd(params.targetDir, ctx.cwd ?? process.cwd());
			const treeRoot = await gitRootOf(exec, startDir);
			if (treeRoot === null) throw new Error(F.notInGitTreeReason(startDir));
			// The claim floor: a commit writes history in this tree — ensure the claim.
			const claim = await ensureClaimAt(exec, startDir, sid);
			if (!claim.ok) throw new Error(claim.reason);

			// Staged diff + bind.
			const stat = await exec("git", ["diff", "--cached", "--stat"], { cwd: treeRoot });
			if (stat.code !== 0) throw new Error(`git diff --cached failed: ${stat.stderr.trim()}`);
			if (stat.stdout.trim() === "") throw new Error(F.nothingStagedReason());
			const treeHash = await writeTree(exec, treeRoot);
			const repoIdent = await repoIdentity(exec, treeRoot);
			const commitPreApproved = standingCovers(cfg, repoIdent, "commit") ? "standing allow" : grants.has("commit") ? "session approval" : undefined;
			let bindSource: string;
			const bind = findBind(treeRoot, "tree", treeHash, sid);
			if (bind !== undefined) {
				bindSource = `bind row (session ${bind.sid.slice(0, 8)})`;
			} else if (commitPreApproved !== undefined) {
				// A pre-approval speaks for the commit — the bind is waived (the row still spends when present)
				bindSource = `waived (${commitPreApproved})`;
			} else {
				throw new Error(F.bindUnboundReason());
			}

			// Approval: standing → session → dialog.
			let approvalSource: string;
			if (standingCovers(cfg, repoIdent, "commit")) {
				approvalSource = "standing allow (pi-kit.json)";
			} else if (grants.has("commit")) {
				approvalSource = "session approval";
			} else if (ctx.hasUI) {
				const message = commitMessage(params, identity);
				const choice = await ctx.ui.select(F.commitDialogBody(stat.stdout, params.subject, message.split("\n").length), [...F.DIALOG_CHOICES_SESSION], PERMISSION_DIALOG);
				if (choice === undefined || choice === "Refuse") throw new Error("commit refused in dialog");
				approvalSource = "dialog";
				if (choice === "Approve for this session") {
					const fail = recordEntry({ granted: ["commit"], source: "dialog" });
					if (fail === undefined) {
						grants.add("commit");
						approvalFooter();
					} else {
						approvalSource = `dialog — ${F.approvalRecordFailedReason(fail)}; the grant did not persist`;
					}
				}
			} else {
				throw new Error(F.commitUnapprovedHeadlessReason());
			}

			// Commit with hooks on (no --no-verify anywhere).
			const message = commitMessage(params, identity);
			const commitRun = await exec("git", ["commit", "-m", message], { cwd: treeRoot, timeout: 120_000 });
			const hookOutput = `${commitRun.stdout}${commitRun.stderr}`.trim();
			if (commitRun.code !== 0) {
				throw new Error(`git commit exited ${commitRun.code} (hooks on) — the bind row stays unspent:\n${hookOutput}`);
			}

			// Landing verification: the log-verified commit; a hook that mutated the
			// index mid-commit lands a diverged tree — state it, keep the row.
			const shaRun = await exec("git", ["rev-parse", "HEAD"], { cwd: treeRoot });
			if (shaRun.code !== 0) throw new Error(`post-commit verification failed — git rev-parse HEAD: ${shaRun.stderr.trim()}`);
			const treeRun = await exec("git", ["rev-parse", "HEAD^{tree}"], { cwd: treeRoot });
			const landingTree = treeRun.stdout.trim();
			if (landingTree !== "" && landingTree !== treeHash) {
				return {
					content: [{ type: "text", text: F.commitDivergedBody(treeHash, landingTree) }],
					isError: true,
					details: { bindSource, approvalSource, hookOutput, diverged: true },
				};
			}
			const sha = shaRun.stdout.trim();
			const logRun = await exec("git", ["log", "-1", "--format=%H %s"], { cwd: treeRoot });
			if (!logRun.stdout.trim().startsWith(sha)) {
				throw new Error(`log verification failed — HEAD ${sha} does not match git log output:\n${logRun.stdout.trim()}`);
			}
			if (bind !== undefined) {
				const self = selfOf(sid);
				if (!spendBind(treeRoot, self, "tree", treeHash)) {
					throw new Error(`commit landed (${sha}) but the binds lock was held — the row stays unspent and ages out harmlessly (rows are hash-keyed); no re-bind needed.`);
				}
			}
			return ok(F.commitBody(sha, approvalSource, bindSource, bind !== undefined, hookOutput, stat.stdout.trim(), message), { sha, bindSource, approvalSource });
		},
	});
	pi.registerTool(commitTool);

	// --- draft -----------------------------------------------------------------------------

	const draftTool = defineTool({
		name: "draft",
		label: "Draft the PR body",
		description:
			"Write/overwrite pr_<branch-slug>.md in the project root — the paste-ready PR body. " +
			"Compose the body filling the repo's PR template when one exists (any heading level; coverage checked line-exact); an AI-assistance section is appended from `assistance` when neither the body nor the template carries one. " +
			"Returns the body, a locally-derived compare URL, and the landed base..head commits (for body-sync). No posting, no network.",
		parameters: Type.Object({
			body: Type.String({ description: "The PR body you composed (what/why, root cause, tests+results, disclosures)" }),
			assistance: Type.Optional(Type.String({ description: "AI-assistance section content when the body carries none: what the agent did, what the human reviewed and stands behind" })),
			base: Type.Optional(Type.String({ description: "Base branch (default: the remote HEAD branch, else 'main')" })),
			head: Type.Optional(Type.String({ description: "Head branch (default: the current branch)" })),
			targetDir: Type.Optional(Type.String({ description: "Operate on the repo containing this path — default: the session's cwd; the draft lands in that repo's root and reads its template and remote" })),
		}),

		async execute(_id, params, _signal, _onUpdate, ctx) {
			const startDir = targetOrCwd(params.targetDir, ctx.cwd ?? process.cwd());
			const treeRoot = await gitRootOf(exec, startDir);
			if (treeRoot === null) throw new Error(F.notInGitTreeReason(startDir));
			// Precondition first: an unborn branch has no head and no base..head range —
			// name it, never leak the git fatal.
			const headOk = await exec("git", ["rev-parse", "--verify", "HEAD"], { cwd: treeRoot });
			if (headOk.code !== 0) {
				throw new Error(F.unbornHeadReason("draft derives the head branch and the landed base..head commits from history", "draft"));
			}
			const head = params.head ?? (await headBranch(exec, treeRoot));
			const base = params.base ?? (await defaultBase(exec, treeRoot));
			const template = readTemplate(treeRoot);
			const identity = identityFrom(cfg.agentName, ctx.model as any);
			const check = checkDraft(params.body, params.assistance, template?.text, identity);
			if (check.assistanceConflict) throw new Error(F.assistanceConflictReason());
			if (check.templateMissing.length > 0) throw new Error(F.templateMissingReason(template!.path, check.templateMissing));
			// The draft lands first — the deliverable survives a missing compare URL.
			const file = path.join(treeRoot, `pr_${slugify(head)}.md`);
			fs.writeFileSync(file, `${check.body}\n`);
			// Compare URL — local string work from the push remote.
			let url: string;
			try {
				url = await pushRemoteUrl(exec, treeRoot);
			} catch (e) {
				throw new Error(`${(e as Error).message} ${F.draftKeptNote(file)}`);
			}
			const ident = parseRemoteUrl(url);
			if (ident === undefined || !isGithubHost(ident.host)) {
				throw new Error(F.unparseableRemoteReason(url, base, head, file));
			}
			const compare = `https://${ident.host}/${ident.owner}/${ident.name}/compare/${base}...${head}`;
			const commits = await logRange(exec, treeRoot, base, head);
			return ok(F.draftBody(file, compare, base, head, commits, check.body), { body: check.body, path: file, compare, base, head });
		},
	});
	pi.registerTool(draftTool);


	// --- post --------------------------------------------------------------------------------

	const postTool = defineTool({
		name: "post",
		label: "Post to GitHub",
		description:
			"One call composes and posts to GitHub via the user's gh CLI: a review (kind review — COMMENT event only, inline threads; it can never approve or request changes), " +
			"a PR/issue comment, a reply in a review thread, or a PR (create — draft: true opens it as a draft — or edit with number: title/body, or draft: true/false to convert the draft state). " +
			"Present the texts in the conversation and post the same structured inputs — composition is deterministic. " +
			"Gated on the comment/pr actions — no claim, no bind file, works in any repo.",
		parameters: Type.Object({
			kind: stringEnum(["review", "comment", "reply", "pr"] as const, { description: "Which posting surface" }),
			repo: Type.Optional(Type.String({ description: "Target repo 'owner/name' — required when the target is not the session's repo (fork→upstream posts name it)" })),
			number: Type.Optional(Type.Number({ description: "PR/issue number (review/comment/reply); kind pr: present = edit, absent = create", minimum: 1 })),
			verdict: Type.Optional(
				stringEnum(["addressed", "skipped", "clean", "minor", "blocking"] as const, {
					description: "kind review: clean | minor | blocking (the summary verdict); kind reply: addressed | skipped — pick per kind",
				}),
			),
			text: Type.Optional(Type.String({ description: "kind review: the summary text below the verdict line (findings, coverage, accounting) — the review kind's prose param is `text`; `comment` and `pr` use `body` — no AI-assistance disclosure; the tool appends the footer" })),
			comments: Type.Optional(
				Type.Array(
					Type.Object({
						file: Type.String({ description: "The thread's anchor — a path in the PR diff, as the PR diff shows it; GitHub threads diffed files only, so a finding elsewhere anchors on the nearest diffed line and passes cites" }),
						line: Type.Number({ description: "The line the thread anchors to (right side); outside the file's hunks it moves to the nearest diffed line", minimum: 1 }),
						severity: stringEnum(["blocking", "minor"] as const, { description: "The finding's severity — the thread opens with it" }),
						label: Type.Optional(Type.String({ description: "A short finding id the summary text refers to (C1, R3) — one token, unique across the review" })),
						cites: Type.Optional(Type.String({ description: "The finding's own location when it is outside the diff — `path:line` or a file, several comma-separated in one string; each links to its file at the PR head" })),
						ask: Type.String({ description: "One imperative ask — the thread's body" }),
						fact: Type.Optional(Type.String({ description: "At most one fact (a sibling path rides here)" })),
					}),
					{ description: "kind review: the inline threads, anchored at file:line" },
				),
			),
			body: Type.Optional(Type.String({ description: "kind comment/pr: the posted body, verbatim (kind review's prose is `text`; kind comment: no AI-assistance disclosure — the tool appends the marker)" })),
			inReplyTo: Type.Optional(Type.Number({ description: "kind reply: the review-comment id answered (gh api GET repos/<o>/<r>/pulls/<n>/comments lists them)", minimum: 1 })),
			quote: Type.Optional(Type.String({ description: "kind reply: the finding, request, or comment answered — rendered at the top as a > blockquote" })),
			answers: Type.Optional(Type.String({ description: "kind reply: the substance — what changed and where; the opener names the commit, so no restatement and no thanks; no AI-assistance disclosure — the tool appends the marker" })),
			commit: Type.Optional(Type.String({ description: "kind reply (addressed): the commit that addressed it — its hex sha, short or full (the reply links it)" })),
			verification: Type.Optional(Type.String({ description: "kind reply: the verification behind the answer — no AI-assistance disclosure; the tool appends the marker" })),
			reason: Type.Optional(Type.String({ description: "kind reply (skipped): why it was skipped — no AI-assistance disclosure; the tool appends the marker" })),
			title: Type.Optional(Type.String({ description: "kind pr: the title" })),
			base: Type.Optional(Type.String({ description: "kind pr create: base branch (default: the remote HEAD branch, else 'main')" })),
			head: Type.Optional(Type.String({ description: "kind pr create: head — 'branch', or 'owner:branch' for fork PRs (default: the current branch)" })),
			draft: Type.Optional(Type.Boolean({ description: "kind pr: create — true opens a draft PR; edit (number, without title/body) — true converts a ready PR to draft, false marks a draft ready for review" })),
		}),

		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (childMarker()) throw new Error(F.postLaneReason());
			const level = ctx.thinkingLevel ?? "";
			if (level === "off" || level === "minimal" || level === "low") {
				throw new Error(`post refuses at thinking '${level}' — a low-thinking poster publishes nothing unverified; re-dispatch or re-run at high thinking.`);
			}
			const errs = validatePost(params);
			if (errs.length > 0) throw new Error(errs.join("\n"));

			// Target identity: the repo param, else the session repo's own; unresolvable demands the param
			// (a fork checkout's push remote names the fork — upstream posts pass repo).
			let targetIdent: string;
			if (params.repo !== undefined) {
				targetIdent = params.repo;
			} else {
				const ident = await repoIdentity(exec, ctx.cwd ?? process.cwd());
				if (ident === undefined) throw new Error(F.postRepoUnresolvedReason());
				targetIdent = ident;
			}
			const [owner, repoName] = targetIdent.split("/");
			const target = `${targetIdent}${params.number !== undefined ? `#${params.number}` : ""}`;

			// GitHub threads diffed files and lines only: an anchor in an undiffed file, or one with no diffed line, refuses before the ask;
			// one on an undiffed line of a diffed file settles onto the nearest diffed line, citing the requested one.
			let threads: PostComment[] = params.comments ?? [];
			let moved: AnchorMove[] = [];
			let blobBase: string | undefined;
			if (params.kind === "review" && params.comments !== undefined && params.comments.length > 0) {
				const filesPath = `repos/${owner}/${repoName}/pulls/${params.number}/files?per_page=100`;
				const files = await pi.exec("gh", ["api", filesPath, "--paginate", "--jq", ".[] | {filename, patch}"], { timeout: 60_000 });
				if (files.code !== 0) throw new Error(F.postGhFailedReason("GET", filesPath, files.code, files.stderr, files.stdout, 0));
				const diffed = parseDiffedFiles(files.stdout);
				const outside = anchorsOutsideDiff(params.comments, new Set(diffed.map((f) => f.filename)));
				if (outside.length > 0) throw new Error(F.postAnchorOutsideDiffReason(outside.map((c) => `${c.file}:${c.line}`)));
				const settled = settleAnchors(params.comments, diffed);
				if (settled.unanchorable.length > 0) throw new Error(F.postAnchorDeletedReason(settled.unanchorable.map((c) => `${c.file}:${c.line}`)));
				threads = settled.comments;
				moved = settled.moved;
				// A cite links its file at the PR head: the head sha and the target's page come from the PR itself,
				// fetched only when a thread cites (a moved thread's cite included).
				if (threads.some((c) => c.cites !== undefined)) {
					const pullPath = `repos/${owner}/${repoName}/pulls/${params.number}`;
					const pr = await pi.exec("gh", ["api", pullPath, "--jq", "{head: .head.sha, base: .base.repo.html_url}"], { timeout: 60_000 });
					if (pr.code !== 0) throw new Error(F.postGhFailedReason("GET", pullPath, pr.code, pr.stderr, pr.stdout, 0));
					const ref = parsePullRef(pr.stdout);
					blobBase = `${ref.base}/blob/${ref.head}/`;
				}
			}

			// kind pr: the draft envelope at the posting boundary (body checks run when a body posts) + create's head/base defaults.
			const p: PostParams = { ...params };
			if (params.kind === "review") {
				p.comments = threads;
				p.blobBase = blobBase;
			}
			// The sha resolves under the target before the ask: the link carries GitHub's canonical full-sha page,
			// and the lookup verifies the commit exists there. Without a commit, replyText refuses at compose time.
			if (params.kind === "reply" && params.verdict === "addressed" && params.commit !== undefined) {
				const commitPath = `repos/${owner}/${repoName}/commits/${params.commit.toLowerCase()}`;
				const r = await pi.exec("gh", ["api", commitPath, "--jq", ".html_url"], { timeout: 60_000 });
				if (r.code !== 0) throw new Error(F.postCommitUnresolvedReason(params.commit, target, r.code, r.stderr, r.stdout));
				p.commitUrl = parseCommitUrl(r.stdout, params.commit);
			}
			if (params.kind === "pr") {
				const treeRoot = await gitRootOf(exec, ctx.cwd ?? process.cwd());
				if (params.body !== undefined) {
					const template = treeRoot === null ? undefined : readTemplate(treeRoot);
					const check = checkPrBody(params.body, template?.text);
					if (check.templateMissing.length > 0) throw new Error(F.templateMissingReason(template!.path, check.templateMissing));
					if (check.assistanceMissing) throw new Error(F.postPrNoAssistanceReason());
				}
				if (params.number === undefined) {
					if (p.head === undefined) {
						if (treeRoot === null) throw new Error("kind 'pr' create without head needs the session inside the repo — or pass head ('owner:branch' for forks) and base explicitly");
						p.head = await headBranch(exec, treeRoot);
					}
					// Outside any tree the documented fallback applies — the same default draft uses when the remote ref is unknown.
					p.base = p.base ?? (treeRoot === null ? "main" : await defaultBase(exec, treeRoot));
				}
				if (params.number !== undefined && params.draft !== undefined) {
					const pullPath = `repos/${owner}/${repoName}/pulls/${params.number}`;
					const r = await pi.exec("gh", ["api", pullPath, "--jq", "{node_id, draft}"], { timeout: 60_000 });
					if (r.code !== 0) throw new Error(F.postGhFailedReason("GET", pullPath, r.code, r.stderr, r.stdout, 0));
					const state = parsePullState(r.stdout, target);
					if (state.draft === params.draft) throw new Error(F.postPrDraftNoopReason(params.number, params.draft));
					p.pullNodeId = state.nodeId;
				}
			}

			const identity = identityFrom(cfg.agentName, ctx.model as any);
			const req = postRequest(p, { owner, name: repoName }, identity);
			// What was SUBMITTED (the request) — response echoes are not verification.
			const anchors = F.postThreadAnchors(threads, moved);
			const submitted =
				p.kind === "review"
					? `summary ${String(req.payload.body).length} chars + ${threads.length} inline threads${anchors !== "" ? ` (${anchors})` : ""}`
					: p.kind === "pr" && p.number === undefined
						? `PR created${p.draft === true ? " as draft" : ""}: ${p.title}`
						: p.kind === "pr"
							? `PR edit: ${
									p.draft !== undefined
										? p.draft
											? "converted to draft"
											: "marked ready for review"
										: [p.title !== undefined ? `title ${p.title.length} chars` : null, p.body !== undefined ? `body ${p.body.length} chars` : null].filter((s) => s !== null).join(" + ")
								}`
							: `body ${String(req.payload.body ?? "").length} chars`;

			// Approval ladder — the target repo's standing allow, the session grant, the dialog.
			const action: ApprovalAction = params.kind === "pr" ? "pr" : "comment";
			let approvalSource: string;
			if (standingCovers(cfg, targetIdent, action)) {
				approvalSource = `standing allow (${action})`;
			} else if (grants.has(action)) {
				approvalSource = "session approval";
			} else if (ctx.hasUI) {
				const choice = await ctx.ui.select(F.postDialogBody(target, submitted), [...F.DIALOG_CHOICES_SESSION], PERMISSION_DIALOG);
				if (choice === undefined || choice === "Refuse") throw new Error(F.dialogRefusedReason(`post (kind ${params.kind}) → ${target}`));
				approvalSource = "dialog";
				if (choice === "Approve for this session") {
					const fail = recordEntry({ granted: [action], source: "dialog" });
					if (fail === undefined) {
						grants.add(action);
						approvalFooter();
						approvalSource = "dialog (approved for this session)";
					} else {
						approvalSource = `dialog (approve once — ${F.approvalRecordFailedReason(fail)})`;
					}
				}
			} else {
				const suggestion = ` Standing allow for this shape: { "repo": "${targetIdent}", "shapes": ["${action}"] } in pi-kit.json standingAllows.`;
				throw new Error(F.uncoveredReason(`post (kind ${params.kind}) → ${target}`, suggestion));
			}

			// The payload rides the user's gh; nothing local is written outside the tmpdir.
			const dir = fs.mkdtempSync(path.join(tmpdir(), "pi-kit-post-"));
			let url: string;
			try {
				const file = path.join(dir, "payload.json");
				fs.writeFileSync(file, JSON.stringify(req.payload));
				const r = await pi.exec("gh", ["api", "-X", req.method, req.path, "--input", file], { timeout: 60_000 });
				if (r.code !== 0) throw new Error(F.postGhFailedReason(req.method, req.path, r.code, r.stderr, r.stdout, threads.length));
				url = parsePostUrl(req, r.stdout, target);
			} finally {
				fs.rmSync(dir, { recursive: true, force: true });
			}
			return ok(F.postBody(params.kind, target, url, submitted, approvalSource), { url, kind: params.kind, repo: targetIdent, number: params.number });
		},
	});
	pi.registerTool(postTool);

	// --- buildkite ---------------------------------------------------------------------------------
	// Anonymous GETs to buildkite.com's public data routes — the one network call pi-kit makes itself.

	const BUILDKITE_UA = "pi-kit buildkite reader (+https://github.com/zhtmike/pi-kit)";

	/**
	 * The HTTP caller: each request bounded by a deadline joined with the tool's abort signal, no redirect
	 * followed of its own (the core follows exactly one, for a log, to an https: location), the bytes
	 * counted before decoding so a short read is visible.
	 */
	const buildkiteHttp: HttpFn = async (req, signal) => {
		const deadline = AbortSignal.timeout(req.timeoutMs);
		const joined = signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
		try {
			const res = await fetch(req.url, { redirect: "manual", signal: joined, headers: { "user-agent": BUILDKITE_UA } });
			const buf = new Uint8Array(await res.arrayBuffer());
			return { status: res.status, contentType: res.headers.get("content-type") ?? undefined, location: res.headers.get("location") ?? undefined, body: new TextDecoder().decode(buf), bytes: buf.byteLength };
		} catch (e) {
			const failure: HttpFailure =
				deadline.aborted ? { kind: "timeout", url: req.url, detail: "" }
				: signal?.aborted === true ? { kind: "aborted", url: req.url, detail: "" }
				: { kind: "network", url: req.url, detail: e instanceof Error ? e.message : String(e) };
			throw failure;
		}
	};

	const buildkiteTool = defineTool({
		name: "buildkite",
		label: "Read a Buildkite build",
		description:
			"Read a public Buildkite build without credentials: `jobs` (default) lists the jobs that did not pass; " +
			"`log` returns one job's log, cleaned — its failure-looking lines and end by default, else lines matching `match`, else the last `tail` lines. " +
			"`build` takes the pasted URL or `org/pipeline#number`, which results print. Results end in ready-to-issue `[next: …]` calls. " +
			"Public pipelines need no login — the client-rendered page's Log In header is not an auth wall; the REST API, Buildkite MCP and `bk` are members-only. " +
			"Lanes need `buildkite` in their `tools` allowlist.",
		parameters: Type.Object({
			build: Type.String({ description: "The build's address: the pasted URL https://buildkite.com/<org>/<pipeline>/builds/<n> (a #<job uuid> fragment selects that job for log), or the short form org/pipeline#<n> that results print" }),
			action: Type.Optional(stringEnum(["jobs", "log"] as const, { description: "jobs (default): the build's line and every job that did not pass; log: one job's log, cleaned" })),
			job: Type.Optional(Type.String({ description: "log: a job id, or a name substring unique among the build's jobs; omitted when exactly one job did not pass" })),
			match: Type.Optional(Type.String({ description: "log: a regular expression (JavaScript syntax) — the matching lines instead of the failure-looking ones" })),
			tail: Type.Optional(Type.Integer({ description: "log: the last `tail` lines instead — another view; pass either match or tail, not both", minimum: 1 })),
		}),

		async execute(_id, params, signal, _onUpdate, _ctx) {
			const r = await readBuild(params, buildkiteHttp, signal ?? undefined);
			if (!r.ok) throw new Error(`${r.reason}\n${F.nextHint(r.next)}`);
			const result = r.result;
			const details = result.kind === "jobs" ? { target: shortForm(result.target), counts: result.counts } : { target: shortForm(result.target), job: result.job.record.id };
			return ok(result.kind === "jobs" ? F.buildkiteJobsBody(result) : F.buildkiteLogBody(result), details);
		},
	});
	pi.registerTool(buildkiteTool);

	// --- /btw — the one-shot side question ------------------------------------------------------
	// The handler returns after the loading line: pi awaits command handlers, and at idle an awaited side call
	// would hold the owner's next prompt — so the probes and the model call run detached under the slot below.

	let btwModel: Model<Api> | null = null;
	let btwOffReason: string | null = null;
	const tracker: InFlightTracker = createTracker();
	const btwSlot: InFlightSlot = createInFlightSlot();

	pi.on("agent_start", () => tracker.on({ type: "agent_start", at: Date.now() }));
	pi.on("tool_execution_start", (e) => tracker.on({ type: "tool_execution_start", at: Date.now(), toolCallId: e.toolCallId, toolName: e.toolName, args: e.args }));
	pi.on("tool_execution_end", (e) => tracker.on({ type: "tool_execution_end", toolCallId: e.toolCallId }));
	pi.on("agent_settled", () => tracker.on({ type: "agent_settled" }));
	pi.on("before_agent_start", (event, ctx) => {
		// The aside is stale once the owner moves on — the next prompt clears it. A /btw still in flight is not
		// cancelled: its answer lands and then follows the same rule. Never at agent_settled, which can fire before the answer is read.
		if (event.messageType === "user" && ctx.hasUI) ctx.ui.setWidget(BTW_WIDGET_KEY, undefined);
	});
	pi.on("session_shutdown", (_event, ctx) => {
		btwSlot.release();
		// The aside leaves with its session — the interactive host clears widgets on a switch, RPC does not.
		if (ctx.hasUI) ctx.ui.setWidget(BTW_WIDGET_KEY, undefined);
	});

	/** Every step under the slot's signal — a newer /btw or a shutdown stops the probes too. */
	async function runSteps(steps: readonly ProbeStep[], cwd: string, signal: AbortSignal): Promise<StepResult[]> {
		return Promise.all(
			steps.map(async (s): Promise<StepResult> => {
				const r = await pi.exec(s.argv[0]!, s.argv.slice(1), { cwd, timeout: PROBE_TIMEOUT_MS, maxBuffer: PROBE_MAX_BUFFER, signal });
				return { argv: s.argv, stdout: r.stdout, stderr: r.stderr, code: r.code, killed: r.killed, truncated: r.truncated };
			}),
		);
	}

	/** Hands a record to pi.appendUsage; a failure returns its message for the caller's own channel — never a lost answer or title. */
	const appendUsage = (record: UsageRecord<Usage>): string | undefined => {
		try {
			pi.appendUsage(record);
			return undefined;
		} catch (e) {
			return (e as Error).message;
		}
	};

	type BtwOutcome = { ok: true; text: string; source?: AssistantMessage } | { ok: false; kind: "deadline" | "error" | "empty"; detail: string; source?: AssistantMessage };

	/**
	 * The side call: probes first, in parallel, then one model request under the slot's signal. Takes no
	 * context — everything session-bound is read at dispatch, since a /resume in the probe window would
	 * leave a context read after the await throwing on a stale session.
	 */
	async function askBtw(
		question: string,
		snapshot: string,
		status: InFlightStatus,
		model: Model<Api>,
		registry: ExtensionContext["modelRegistry"],
		cwd: string,
		signal: AbortSignal,
	): Promise<BtwOutcome> {
		const probes = await Promise.all(PROBE_NAMES.map(async (name): Promise<readonly [string, string]> => [name, probeText(name, await runSteps(PROBES[name], cwd, signal))]));
		const req = btwRequest(question, snapshot, status, probes);
		let result;
		try {
			result = await registry.streamSimple(model, req, { signal, reasoning: "low", maxTokens: req.maxTokens, cacheRetention: "none" }).result();
		} catch (e) {
			return { ok: false, kind: signal.aborted ? "deadline" : "error", detail: (e as Error).message };
		}
		// Every outcome past the await carries the call's spend — a deadline or an error still cost tokens.
		if (result.stopReason === "aborted") return { ok: false, kind: "deadline", detail: "", source: result };
		if (result.stopReason === "error") return { ok: false, kind: "error", detail: result.errorMessage ?? "", source: result };
		const text = answerText(result.content);
		return text === "" ? { ok: false, kind: "empty", detail: "", source: result } : { ok: true, text, source: result };
	}

	pi.registerCommand("btw", {
		description: "Ask one side question out of band — answered once below the editor from a session snapshot, the live status, and GPU/CPU probes; never enters the conversation",
		handler: async (args, ctx) => {
			if (!ctx.hasUI) return;
			if (args.trim() === "") {
				btwSlot.release(); // the dismissal is a cancel: a late answer must not re-set the widget
				ctx.ui.setWidget(BTW_WIDGET_KEY, undefined);
				ctx.ui.notify("usage: /btw <question> — one question, answered once below the editor; a bare /btw clears the widget and cancels a pending one", "info");
				return;
			}
			if (btwModel === null || cfg.btw === null) {
				if (btwOffReason === null) throw new Error("/btw is off with no reason recorded — loadConfig warns for an off section and the resolver records its own; environment defect, report it");
				ctx.ui.notify(F.sectionOffNotice("btw", btwOffReason), "warning");
				return;
			}
			// Everything session-bound is read here, before the first await (see askBtw).
			const question = args.trim();
			const snapshot = sessionSnapshot(ctx.sessionManager.getBranch());
			const status = tracker.status(Date.now());
			const { registry, cwd, ui } = { registry: ctx.modelRegistry, cwd: ctx.cwd, ui: ctx.ui };
			const timeoutMs = cfg.btw.timeoutMs;
			const { controller, isCurrent } = btwSlot.take();
			const show = (body: string): void => {
				if (!isCurrent()) return;
				try {
					ui.setWidget(BTW_WIDGET_KEY, btwWidgetLines(question, body), { placement: "belowEditor" });
				} catch {
					/* a throw inside a detached chain is an unhandled rejection — the one thing this catch is for */
				}
			};
			show(BTW_LOADING);
			const timer = setTimeout(() => controller.abort(), timeoutMs);
			timer.unref();
			const done = (body: string): void => {
				clearTimeout(timer);
				show(body);
			};
			// The spend books only while this call is still the slot's — a cancelled call's answer lands nowhere, and so does its record.
			const book = (source: AssistantMessage | undefined): void => {
				const record = source !== undefined && isCurrent() ? usageRecordFor("btw", source) : undefined;
				if (record === undefined) return;
				const failed = appendUsage(record);
				if (failed === undefined) return;
				try {
					ui.notify(F.usageFailedNotice("btw", failed), "warning");
				} catch {
					/* a replaced session's context — nothing to tell */
				}
			};
			void askBtw(question, snapshot, status, btwModel, registry, cwd, controller.signal).then(
				(r) => {
					book(r.source);
					done(r.ok ? r.text : btwFailureLine(r.kind, r.detail, timeoutMs));
				},
				(e: unknown) => done(btwFailureLine("error", (e as Error).message, timeoutMs)),
			);
		},
	});

	// --- /continue — resume an interrupted run ---------------------------------------------------
	// The tail says how the branch ends; the one turn starter pi has from idle is a custom message, sent hidden
	// (display: false) — the transcript records pi-kit's note, never a user's words, and the cached prefix survives.

	const CONTINUE_ENTRY = "pi-kit-continue";

	pi.registerCommand("continue", {
		description: "Resume the run an interrupted session ended with — a reply that never came, a truncated reply, or tool calls that produced no result (confirmed first); never a user message",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI) return;
			const decision = continueDecision(classifyTail(ctx.sessionManager.getBranch()), { idle: ctx.isIdle(), pending: ctx.hasPendingMessages() });
			if (decision.action === "noop") {
				ctx.ui.notify(decision.notice, "info");
				return;
			}
			if (ctx.model === undefined) {
				ctx.ui.notify("/continue: no model selected — /model first", "error");
				return;
			}
			if (!ctx.modelRegistry.hasConfiguredAuth(ctx.model)) {
				ctx.ui.notify(`/continue: no configured auth for ${ctx.model.provider}/${ctx.model.id} — /login, then /reload`, "error");
				return;
			}
			if (decision.action === "confirm") {
				// pi tells the model the unanswered calls produced no result; it may run them again — so the user sees them first.
				const yes = await ctx.ui.confirm(F.continueConfirmTitle(), F.continueConfirmBody(danglingCallsLine(decision.calls)));
				if (!yes) {
					ctx.ui.notify("not continued — refused in dialog", "info");
					return;
				}
			}
			pi.sendMessage({ customType: CONTINUE_ENTRY, content: decision.note, display: false }, { triggerTurn: true });
			ctx.ui.notify(decision.notice, "info");
		},
	});

	// --- session titles --------------------------------------------------------------------
	// One background call per interactive session names it from its first user prompt, with the configured model or none
	// (resolved at session start — a bad pin turns the titler off); a name set by hand wins, checked at trigger and at set time.

	/** The one in-flight call — `session_shutdown` and a hand-set name abort through its controller. */
	let inflight: { sid: string; controller: AbortController } | null = null;
	const attempted = new Set<string>();
	let titler: SessionTitleConfig | null = cfg.sessionTitle;
	let titleModel: Model<Api> | null = null;

	const warn = (ctx: ExtensionContext, text: string): void => {
		try {
			ctx.ui.notify(text, "warning");
		} catch {
			/* a replaced session's context — nothing to tell */
		}
	};
	const notify = (ctx: ExtensionContext, reason: string): void => warn(ctx, F.sessionTitleFailedNotice(reason));

	pi.on("session_start", (_event, ctx) => {
		// A soft section's config error is a startup warning, never a fence — the gates read none of these sections.
		if (ctx.hasUI) for (const w of loaded.warnings) ctx.ui.notify(F.sectionOffNotice(w.section, w.message), "warning");
		const resolve = (section: "sessionTitle" | "btw", pin: { model: string }) =>
			resolveTitleModel<Model<Api>>(section, pin, (m) => ctx.modelRegistry.hasConfiguredAuth(m), (p, id) => ctx.modelRegistry.find(p, id));
		titleModel = null;
		if (titler !== null) {
			const pick = resolve("sessionTitle", titler);
			if (pick.ok) titleModel = pick.model;
			else {
				titler = null;
				if (ctx.hasUI) ctx.ui.notify(F.sectionOffNotice("sessionTitle", pick.reason), "warning");
			}
		}
		btwModel = null;
		btwOffReason = loaded.warnings.find((w) => w.section === "btw")?.message ?? null;
		if (cfg.btw !== null) {
			const pick = resolve("btw", cfg.btw);
			if (pick.ok) btwModel = pick.model;
			else {
				btwOffReason = pick.reason;
				if (ctx.hasUI) ctx.ui.notify(F.sectionOffNotice("btw", pick.reason), "warning");
			}
		}
	});

	/** The background call: ask, sanitize, set — every failure is one warning naming the fix. */
	async function title(sid: string, prompt: string, controller: AbortController, ctx: ExtensionContext, section: SessionTitleConfig, model: Model<Api>): Promise<void> {
		// Claims the call's result slot: false once it stopped being the in-flight call of the current session
		// (shutdown or a hand-set name cleared the handle) — then its outcome is nobody's to report.
		const settle = (): boolean => {
			if (inflight === null || inflight.controller !== controller || sid !== currentSid) return false;
			inflight = null;
			return true;
		};

		const name = `${model.provider}/${model.id}`;
		const req = titleRequest(section, prompt);
		const timer = setTimeout(() => controller.abort(), section.timeoutMs);
		timer.unref();
		let result;
		try {
			result = await ctx.modelRegistry.streamSimple(model, req, { signal: controller.signal, reasoning: "minimal", maxTokens: req.maxTokens, cacheRetention: "none" }).result();
		} catch (e) {
			clearTimeout(timer);
			if (settle()) notify(ctx, `the title model (${name}) threw — ${(e as Error).message}`);
			return;
		}
		clearTimeout(timer);
		if (!settle()) return;
		// Books before the stop-reason checks: an aborted or failed call spent its tokens all the same.
		const record = usageRecordFor("session_title", result);
		if (record !== undefined) {
			const failed = appendUsage(record);
			if (failed !== undefined) warn(ctx, F.usageFailedNotice("sessionTitle", failed));
		}
		// Live and aborted can only be the deadline: every other abort cleared the handle first.
		if (result.stopReason === "aborted") {
			notify(ctx, `the title model (${name}) did not answer within ${section.timeoutMs} ms — raise sessionTitle.timeoutMs or pin a faster model`);
			return;
		}
		if (result.stopReason === "error") {
			notify(ctx, `the title model (${name}) failed — ${result.errorMessage ?? "unknown error"}`);
			return;
		}
		const text = result.content
			.filter((c): c is { type: "text"; text: string } => c.type === "text")
			.map((c) => c.text)
			.join("\n");
		const title = cleanTitle(text, section.maxLength);
		if (title === undefined) {
			notify(ctx, `the title model (${name}) returned no usable title`);
			return;
		}
		// Named by hand while the call ran — never overwritten.
		if (pi.getSessionName() !== undefined) return;
		try {
			pi.setSessionName(title);
		} catch (e) {
			// A replaced session's API throws here too — then the notify below is a no-op as well.
			notify(ctx, `could not set the session name — ${(e as Error).message}`);
		}
	}

	pi.on("session_shutdown", () => {
		// Every shutdown reason — the captured pi/ctx go stale once the session is replaced.
		inflight?.controller.abort();
		inflight = null;
	});
	pi.on("session_info_changed", (event) => {
		// A cleared name stays clear for the rest of the process; a name set by hand makes the call moot.
		if (event.name === undefined) attempted.add(currentSid);
		else if (inflight !== null) {
			inflight.controller.abort();
			inflight = null;
		}
	});
	pi.on("before_agent_start", (event, ctx) => {
		// Interactive sessions only (TUI and RPC) — print/JSON runs have nothing to browse back to.
		if (event.messageType !== "user" || !ctx.hasUI || titler === null || titleModel === null) return;
		const sid = ctx.sessionManager.getSessionId() ?? "";
		if (sid === "" || attempted.has(sid) || pi.getSessionName() !== undefined) return;
		// The prompt starting the run is persisted after this event — a fresh session has no user
		// message on its branch yet; a resumed or forked one is titled from its first.
		const prompt = firstUserPrompt(ctx.sessionManager.getBranch()) ?? event.prompt;
		if (prompt.trim() === "") return;
		attempted.add(sid);
		const controller = new AbortController();
		inflight = { sid, controller };
		void title(sid, prompt, controller, ctx, titler, titleModel);
	});
}
