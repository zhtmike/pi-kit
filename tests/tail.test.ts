import assert from "node:assert/strict";
import { classifyTail, continueDecision, danglingCallsLine, type TailEntry } from "../src/tail.ts";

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

/** A fixture entry — built like a real one, with the fields pi writes beyond the slice the classifier reads. */
const E = (e: object): TailEntry => e as TailEntry;
const user = (text = "go"): TailEntry => E({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });
const call = (id: string, name: string, args: unknown) => ({ type: "toolCall", id, name, arguments: args });
const assistant = (blocks: unknown[], stopReason = "stop"): TailEntry => E({ type: "message", message: { role: "assistant", stopReason, content: blocks } });
const result = (toolCallId: string, toolName: string, isError = false): TailEntry => E({ type: "message", message: { role: "toolResult", toolCallId, toolName, isError, content: [{ type: "text", text: isError ? "Operation aborted" : "ok" }] } });
const bash = (excludeFromContext = false): TailEntry => E({ type: "message", message: { role: "bashExecution", command: "ls", exitCode: 0, excludeFromContext } });
const custom = (customType = "pi-kit-continue"): TailEntry => E({ type: "custom_message", customType, content: "resume" });

// --- classifyTail ----------------------------------------------------------------------------------

t("classifyTail: empty — no entries, or nothing the model's context would end with", () => {
	assert.deepEqual(classifyTail([]), { kind: "empty" });
	assert.deepEqual(classifyTail([E({ type: "label", targetId: "x" }), E({ type: "compaction", summary: "s" })]), { kind: "empty" });
	assert.deepEqual(classifyTail([bash(true)]), { kind: "empty" }); // a !! command alone is not context
});

t("classifyTail: answered — an assistant that stopped with no tool calls; a leaf toolResult with every call answered is awaiting-reply", () => {
	assert.deepEqual(classifyTail([user(), assistant([{ type: "text", text: "done" }])]), { kind: "answered" });
	assert.deepEqual(classifyTail([user(), assistant([{ type: "text", text: "working" }, call("c1", "bash", { command: "npm test" })], "toolUse"), result("c1", "bash")]), {
		kind: "awaiting-reply",
		after: "toolResult",
	});
	assert.deepEqual(classifyTail([user(), assistant([call("c1", "bash", { command: "a" }), call("c2", "read", { path: "x" })], "toolUse"), result("c2", "read"), result("c1", "bash")]), { kind: "awaiting-reply", after: "toolResult" }); // order of results does not matter
});

t("classifyTail: awaiting-reply after a user message, a custom message, or a ! command in context", () => {
	assert.deepEqual(classifyTail([user()]), { kind: "awaiting-reply", after: "user" });
	assert.deepEqual(classifyTail([user(), assistant([{ type: "text", text: "hi" }]), custom()]), { kind: "awaiting-reply", after: "custom" });
	assert.deepEqual(classifyTail([user(), assistant([{ type: "text", text: "hi" }]), bash()]), { kind: "awaiting-reply", after: "bash" });
});

t("classifyTail: dangling — an assistant whose calls have no results, whatever its stop reason; a leaf result leaving a sibling unanswered", () => {
	assert.deepEqual(classifyTail([user(), assistant([call("c1", "bash", { command: "git push" }), call("c2", "edit", { path: "src/a.ts" })], "toolUse")]), {
		kind: "dangling",
		calls: [
			{ name: "bash", summary: "git push" },
			{ name: "edit", summary: "src/a.ts" },
		],
	});
	assert.deepEqual(classifyTail([user(), assistant([call("c1", "bash", { command: "sleep 9" })], "length")]), { kind: "dangling", calls: [{ name: "bash", summary: "sleep 9" }] }); // pi never rewrites a stop reason
	assert.deepEqual(classifyTail([user(), assistant([call("c1", "bash", { command: "a" }), call("c2", "bash", { command: "b" })], "toolUse"), result("c1", "bash")]), { kind: "dangling", calls: [{ name: "bash", summary: "b" }] });
	// results split across two assistant messages: the first's calls answered, the second's not
	assert.deepEqual(classifyTail([user(), assistant([call("c1", "bash", { command: "a" })], "toolUse"), result("c1", "bash"), assistant([call("c2", "write", { path: "x" })], "toolUse")]), {
		kind: "dangling",
		calls: [{ name: "write", summary: "x" }],
	});
});

t("classifyTail: interrupted — the Esc-during-tools tail as pi writes it: calls, 'Operation aborted' results, then an empty aborted assistant", () => {
	const tail = [user(), assistant([call("c1", "bash", { command: "sleep 20" })], "toolUse"), result("c1", "bash", true), assistant([], "aborted")];
	assert.deepEqual(classifyTail(tail), { kind: "interrupted", stopReason: "aborted" });
	assert.deepEqual(classifyTail([user(), assistant([{ type: "text", text: "" }], "error")]), { kind: "interrupted", stopReason: "error" });
	assert.deepEqual(classifyTail([user(), assistant([call("c1", "bash", { command: "sleep 20" })], "aborted")]), { kind: "interrupted", stopReason: "aborted" }); // calls on an aborted turn are not dangling: pi-ai drops the turn before tracking them
});

t("classifyTail: truncated — a length stop with no calls", () => {
	assert.deepEqual(classifyTail([user(), assistant([{ type: "text", text: "once upon" }], "length")]), { kind: "truncated" });
});

t("classifyTail: non-message entries and !! commands after the leaf are walked over", () => {
	assert.deepEqual(classifyTail([user(), assistant([{ type: "text", text: "done" }]), bash(true)]), { kind: "answered" });
	assert.deepEqual(classifyTail([user(), assistant([{ type: "text", text: "done" }]), E({ type: "model_change", provider: "zai", modelId: "x" }), E({ type: "session_info", name: "n" })]), { kind: "answered" });
	assert.deepEqual(classifyTail([user(), assistant([call("c1", "bash", { command: "x" })], "toolUse"), E({ type: "label", targetId: "u" })]), { kind: "dangling", calls: [{ name: "bash", summary: "x" }] });
});

// --- continueDecision -------------------------------------------------------------------------------

const idle = { idle: true, pending: false };

t("continueDecision: a running or queued session is a noop; so are an empty branch and a completed turn", () => {
	assert.deepEqual(continueDecision({ kind: "awaiting-reply", after: "user" }, { idle: false, pending: false }), { action: "noop", notice: "nothing to continue — a run is in progress" });
	assert.deepEqual(continueDecision({ kind: "dangling", calls: [] }, { idle: true, pending: true }), { action: "noop", notice: "nothing to continue — messages are queued ahead" });
	assert.deepEqual(continueDecision({ kind: "empty" }, idle), { action: "noop", notice: "nothing to continue — this session has no messages yet" });
	assert.deepEqual(continueDecision({ kind: "answered" }, idle), { action: "noop", notice: "nothing to continue — the last turn completed" });
});

t("continueDecision: a truncated, awaiting, or interrupted tail continues with its own note and notice; a dangling tail confirms and lists the calls", () => {
	const truncated = continueDecision({ kind: "truncated" }, idle);
	assert.equal(truncated.action, "continue");
	assert.match(truncated.note!, /cut at the output limit/);
	const awaiting = continueDecision({ kind: "awaiting-reply", after: "toolResult" }, idle);
	assert.equal(awaiting.action, "continue");
	assert.match(awaiting.note!, /ended without a reply/);
	const interrupted = continueDecision({ kind: "interrupted", stopReason: "error" }, idle);
	assert.equal(interrupted.action, "continue");
	assert.match(interrupted.note!, /aborted or errored and is left out of your context/);
	const calls = [{ name: "bash", summary: "git push" }];
	const dangling = continueDecision({ kind: "dangling", calls }, idle);
	assert.equal(dangling.action, "confirm");
	assert.deepEqual(dangling.calls, calls);
	assert.match(dangling.note!, /did not complete.*say no result was provided.*Check the current state before repeating any side effect/);
	assert.match(dangling.notice, /verify state before repeating/);
	// the notes are pi-kit's words: each names itself as a resume instruction, never a bare "continue"
	for (const d of [truncated, awaiting, interrupted, dangling]) assert.match(d.note!, /^Resume/);
});

t("danglingCallsLine: one line per unanswered call, capped", () => {
	assert.equal(danglingCallsLine([{ name: "bash", summary: "git push" }, { name: "edit", summary: "x".repeat(300) }]), `bash(git push)\nedit(${"x".repeat(95)}…`);
	assert.equal(danglingCallsLine([]), "");
});

process.exit(failures === 0 ? 0 : 1);
