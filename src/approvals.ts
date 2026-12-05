/**
 * The gate-action vocabulary — one table for every gated surface: approve's
 * params, the session-approval record, the footer display, and standingAllows
 * keys (everything except `destructive`, which is session-grantable only).
 * Recognition is the session agent's judgment, not a hard-coded grammar: when
 * the user's TUI message grants gated actions, the agent calls `approve`,
 * which records the grant with the quoted source (the audit trail) — the
 * floors consult the recorded set, dialogs' "for this session" uses the same
 * record, and replay folds the active branch in path order (foldGrants), a quit
 * ending grants in time.
 */

export type ApprovalAction = "commit" | "push" | "pr" | "comment" | "tag" | "release" | "destructive";
/** Every coverable action — approve's vocabulary; the ask-tier actions plus the coarse destructive grant. */
export const ALL_ACTIONS: readonly ApprovalAction[] = ["commit", "push", "pr", "comment", "tag", "release", "destructive"];

export function isApprovalAction(v: string): v is ApprovalAction {
	return (ALL_ACTIONS as readonly string[]).includes(v);
}

/**
 * The session-approval actions a classified command shape can map to. `commit`
 * and `destructive` are absent: bash `git commit` is refuse-tier (the `commit`
 * tool is the route, gated on the `commit` action directly), and refuse rows
 * take the coarse `destructive` grant, never a per-shape one.
 */
export type ShapeAction = Exclude<ApprovalAction, "commit" | "destructive">;

/**
 * The session-approval action a classified command shape maps to, when it is
 * coverable.
 */
export function actionOfShape(shape: string): ShapeAction | undefined {
	const map: Record<string, ShapeAction> = {
		"git push": "push",
		"gh pr create": "pr",
		"gh pr edit": "pr",
		"gh comment": "comment",
		"git tag": "tag",
		"gh release": "release",
	};
	return map[shape];
}

/** Fold one recorded entry onto a grant set (replay folds in order; a clear terminates what precedes). */
export type ApprovalEntry = { granted?: ApprovalAction[]; cleared?: boolean; source?: string };
export function foldEntry(set: Set<ApprovalAction>, e: ApprovalEntry): Set<ApprovalAction> {
	if (e.cleared) return new Set();
	for (const a of e.granted ?? []) set.add(a);
	return set;
}

/** The slice of a session entry the replay reads — pi's `SessionEntry` is assignable. */
export interface GrantEntry {
	type: string;
	id?: string;
	customType?: string;
	data?: unknown;
}

const field = (data: unknown, name: string): unknown => (data !== null && typeof data === "object" ? (data as Record<string, unknown>)[name] : undefined);
const isCleared = (data: unknown): boolean => field(data, "cleared") === true;
/** The valid actions a recorded entry grants — nothing when `granted` is not an array of action names. */
const grantedOf = (data: unknown): ApprovalAction[] => {
	const granted = field(data, "granted");
	return Array.isArray(granted) ? granted.filter(isApprovalAction) : [];
};

/**
 * The grants in force on the active branch: our `custom` entries folded in path
 * order under validation, so a legacy or hand-edited entry adds nothing it did not
 * validly say. A quit ends grants in time, not along the branch — a grant is live
 * only while no `cleared` of ours sits after it anywhere in `fileEntries` (the
 * append-only file order is time order), so `/tree` to before a past quit
 * resurrects nothing; an entry the file does not position is dead, and a
 * duplicated id takes its earliest position — the fail-closed side.
 */
export function foldGrants(branch: readonly GrantEntry[], fileEntries: readonly GrantEntry[], customType: string): Set<ApprovalAction> {
	const ours = (e: GrantEntry): boolean => e.type === "custom" && e.customType === customType;
	const position = new Map<string, number>();
	let lastClear = -1;
	fileEntries.forEach((e, i) => {
		if (e.id !== undefined && !position.has(e.id)) position.set(e.id, i);
		if (ours(e) && isCleared(e.data)) lastClear = i;
	});
	let set = new Set<ApprovalAction>();
	for (const e of branch) {
		if (!ours(e)) continue;
		const at = e.id === undefined ? undefined : position.get(e.id);
		if (at === undefined || at < lastClear) continue;
		if (isCleared(e.data)) set = new Set();
		else set = foldEntry(set, { granted: grantedOf(e.data) });
	}
	return set;
}

/**
 * The coarse all-gates override: a session `destructive` grant covers the refuse
 * rows and the non-owner-push refusal. Standing allows never reach it (config-time
 * pre-approval tops out at ask).
 */
export function refuseCovered(grants: Set<ApprovalAction>): boolean {
	return grants.has("destructive");
}
