/**
 * The gate-action vocabulary — one table for every gated surface: approve's
 * params, the session-approval record, the footer display, and standingAllows
 * keys (everything except `destructive`, which is session-grantable only).
 * Recognition is the session agent's judgment, not a hard-coded grammar: when
 * the user's TUI message grants gated actions, the agent calls `approve`,
 * which records the grant with the quoted source (the audit trail) — the
 * floors consult the recorded set, dialogs' "for this session" uses the same
 * record, and replay folds the active branch in path order (foldGrants). A
 * grant stays in force while its entry is on the branch; nothing clears it,
 * so quit and resume keep it.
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

/** The slice of a session entry the replay reads — pi's `SessionEntry` is assignable. */
export interface GrantEntry {
	type: string;
	customType?: string;
	data?: unknown;
}

const field = (data: unknown, name: string): unknown => (data !== null && typeof data === "object" ? (data as Record<string, unknown>)[name] : undefined);
/** The valid actions an entry grants — a clear from an older version is inert, and malformed `granted` adds nothing. */
const grantedOf = (data: unknown): ApprovalAction[] => {
	if (field(data, "cleared") === true) return [];
	const granted = field(data, "granted");
	return Array.isArray(granted) ? granted.filter(isApprovalAction) : [];
};

/** The grants in force on the active branch, folded in path order under validation — a grant never expires; leaving its branch drops it. */
export function foldGrants(branch: readonly GrantEntry[], customType: string): Set<ApprovalAction> {
	const set = new Set<ApprovalAction>();
	for (const e of branch) {
		if (e.type !== "custom" || e.customType !== customType) continue;
		for (const a of grantedOf(e.data)) set.add(a);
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
