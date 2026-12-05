/**
 * `/continue` — the pure core: the tail classifier that says how the active
 * branch ends (answered, truncated, awaiting a reply, dangling tool calls, or
 * an interrupted turn) and the decision that maps it, the session's idle
 * state, and the pending queue onto continue / confirm / noop. pi never
 * re-executes a restored tool call and drops an aborted or errored assistant
 * turn from the model's context at request time; the classifier leans on both
 * and writes nothing to the file. No host imports — the entry slice below is
 * a structural slice the host types satisfy.
 */

import { clipLine, summarizeArgs } from "./util.ts";

/** The slice of a session entry the classifier reads — pi's `SessionEntry` is assignable. */
export interface TailEntry {
	type: string;
	message?: {
		role?: string;
		stopReason?: string;
		content?: unknown;
		toolCallId?: string;
		excludeFromContext?: boolean;
	};
}

export interface UnansweredCall {
	name: string;
	summary: string;
}

export type TailState =
	| { kind: "empty" }
	| { kind: "answered" }
	| { kind: "truncated" }
	| { kind: "awaiting-reply"; after: "user" | "custom" | "bash" | "toolResult" }
	| { kind: "dangling"; calls: UnansweredCall[] }
	| { kind: "interrupted"; stopReason: string };

interface ToolCallBlock {
	id?: string;
	name?: string;
	arguments?: unknown;
}

function toolCalls(content: unknown): ToolCallBlock[] {
	if (!Array.isArray(content)) return [];
	return content.filter((b) => b !== null && typeof b === "object" && (b as { type?: unknown }).type === "toolCall") as ToolCallBlock[];
}

const callSummary = (c: ToolCallBlock): UnansweredCall => ({ name: c.name ?? "?", summary: summarizeArgs(c.name ?? "", c.arguments) });

/** The entries on the branch the model's context would end with: message entries and custom messages, `!!` commands skipped. */
function contextEntries(branch: readonly TailEntry[]): { entry: TailEntry; index: number }[] {
	const out: { entry: TailEntry; index: number }[] = [];
	branch.forEach((entry, index) => {
		if (entry.type === "custom_message") {
			out.push({ entry, index });
			return;
		}
		if (entry.type !== "message" || entry.message === undefined) return;
		if (entry.message.role === "bashExecution" && entry.message.excludeFromContext === true) return;
		out.push({ entry, index });
	});
	return out;
}

/** The assistant message a tool result answers — the nearest assistant before it on the branch. */
function issuingAssistant(context: { entry: TailEntry; index: number }[], at: number): { entry: TailEntry; index: number } | undefined {
	for (let i = context.length - 1; i >= 0; i--) {
		if (context[i]!.index >= at) continue;
		if (context[i]!.entry.message?.role === "assistant") return context[i]!;
	}
	return undefined;
}

/**
 * How the active branch ends. Walks back over labels, model changes, compaction
 * and branch summaries, and over `!!` commands, to the last entry the model's
 * context would end with; an assistant's tool calls are dangling when no tool
 * result on the branch answers them, whatever its stop reason — pi never
 * rewrites a stop reason, so a `length` turn whose tools never ran dangles too.
 */
export function classifyTail(branch: readonly TailEntry[]): TailState {
	const context = contextEntries(branch);
	const last = context.at(-1);
	if (last === undefined) return { kind: "empty" };
	const m = last.entry.message;
	if (last.entry.type === "custom_message" || m?.role === "user") return { kind: "awaiting-reply", after: last.entry.type === "custom_message" ? "custom" : "user" };
	if (m?.role === "bashExecution") return { kind: "awaiting-reply", after: "bash" };
	if (m?.role === "toolResult") {
		const issuer = issuingAssistant(context, last.index);
		const calls = toolCalls(issuer?.entry.message?.content);
		const answered = new Set(context.filter((c) => c.index > (issuer?.index ?? -1) && c.entry.message?.role === "toolResult").map((c) => c.entry.message!.toolCallId));
		const unanswered = calls.filter((c) => c.id === undefined || !answered.has(c.id)).map(callSummary);
		return unanswered.length === 0 ? { kind: "awaiting-reply", after: "toolResult" } : { kind: "dangling", calls: unanswered };
	}
	if (m?.role === "assistant") {
		if (m.stopReason === "aborted" || m.stopReason === "error") return { kind: "interrupted", stopReason: m.stopReason };
		const calls = toolCalls(m.content);
		if (calls.length > 0) return { kind: "dangling", calls: calls.map(callSummary) };
		return m.stopReason === "length" ? { kind: "truncated" } : { kind: "answered" };
	}
	return { kind: "empty" };
}

export type ContinueDecision =
	| { action: "noop"; notice: string }
	| { action: "continue"; notice: string; note: string }
	| { action: "confirm"; notice: string; note: string; calls: readonly UnansweredCall[] };

export interface SessionIdle {
	idle: boolean;
	pending: boolean;
}

/**
 * The decision: a running or queued session, an empty branch, or a completed
 * turn is a noop; a dangling tail confirms first — the model is told its calls
 * produced nothing and may re-run them, so the user sees what was interrupted;
 * everything else continues.
 */
export function continueDecision(tail: TailState, session: SessionIdle): ContinueDecision {
	if (!session.idle) return { action: "noop", notice: "nothing to continue — a run is in progress" };
	if (session.pending) return { action: "noop", notice: "nothing to continue — messages are queued ahead" };
	switch (tail.kind) {
		case "empty":
			return { action: "noop", notice: "nothing to continue — this session has no messages yet" };
		case "answered":
			return { action: "noop", notice: "nothing to continue — the last turn completed" };
		case "truncated":
			return { action: "continue", notice: "continuing — the previous reply was cut at the output limit", note: RESUME_NOTE.truncated };
		case "awaiting-reply":
			return { action: "continue", notice: "continuing — the previous turn ended without a reply", note: RESUME_NOTE.awaiting };
		case "interrupted":
			return { action: "continue", notice: "continuing — the interrupted turn is left out of the model's context; it resumes from the last valid state", note: RESUME_NOTE.interrupted };
		case "dangling":
			return { action: "confirm", notice: "continuing — the tool calls above produced no result; the model is told to verify state before repeating them", note: RESUME_NOTE.dangling, calls: tail.calls };
	}
}

/** The resume note sent as the hidden custom message that starts the turn; it names what happened, never a user's words. */
const RESUME_NOTE = {
	truncated: "Resume: the previous reply was cut at the output limit before it finished. Continue it.",
	awaiting: "Resume the interrupted run: the previous turn ended without a reply. Continue from where it stopped.",
	interrupted: "Resume the interrupted run: the previous turn was aborted or errored and is left out of your context. Continue from the last valid state.",
	dangling:
		"Resume the interrupted run. The tool calls above did not complete — the run was interrupted mid-run, or cut at the output limit before they ran — and the results you see for them say no result was provided. Check the current state before repeating any side effect.",
} as const;

/** The confirm dialog's body: the unanswered calls, one line each. */
export function danglingCallsLine(calls: readonly UnansweredCall[]): string {
	return calls.map((c) => clipLine(`${c.name}(${c.summary})`, 100)).join("\n");
}
