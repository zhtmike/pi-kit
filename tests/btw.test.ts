import assert from "node:assert/strict";
import {
	BTW_CONTEXT_CHARS,
	BTW_MAX_CHARS,
	BTW_MAX_TOKENS,
	PROBES,
	PROBE_NAMES,
	PROBE_OUTPUT_CHARS,
	answerText,
	btwFailureLine,
	btwRequest,
	btwWidgetLines,
	createInFlightSlot,
	createTracker,
	probeText,
	sessionSnapshot,
	statusLine,
	type SnapshotEntry,
	type StepResult,
} from "../src/btw.ts";
import { summarizeArgs } from "../src/util.ts";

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

const user = (text: string): SnapshotEntry => ({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });
const assistant = (text: string, calls?: { name: string; args: unknown }[], stopReason = "stop"): SnapshotEntry => ({
	type: "message",
	message: { role: "assistant", stopReason, content: [...(text === "" ? [] : [{ type: "text", text }]), ...(calls ?? []).map((c) => ({ type: "toolCall", id: "x", name: c.name, arguments: c.args }))] },
});
const toolResult = (toolName: string, text: string, isError = false): SnapshotEntry => ({ type: "message", message: { role: "toolResult", toolName, isError, content: [{ type: "text", text }] } });
const bash = (command: string, exitCode: number, excludeFromContext = false): SnapshotEntry => ({ type: "message", message: { role: "bashExecution", command, exitCode, excludeFromContext } });

// --- the snapshot ----------------------------------------------------------------------------------

t("sessionSnapshot: one line per message-bearing entry — user, assistant with its calls, tool results, bash in context, custom messages", () => {
	const s = sessionSnapshot([
		{ type: "session" },
		{ type: "model_change", provider: "zai", modelId: "x" } as SnapshotEntry,
		user("fix the login bug"),
		assistant("Running the tests", [{ name: "bash", args: { command: "npm test" } }, { name: "edit", args: { path: "src/a.ts" } }], "toolUse"),
		toolResult("bash", "170 tests pass"),
		toolResult("edit", "oldText not found", true),
		bash("git status", 0),
		assistant("Done"),
		{ type: "custom_message", customType: "pi-kit-continue", content: "Resume the interrupted run." } as SnapshotEntry,
	]);
	assert.equal(
		s,
		[
			"user: fix the login bug",
			"assistant: Running the tests [calls: bash(npm test), edit(src/a.ts)]",
			"toolResult(bash): ok 170 tests pass",
			"toolResult(edit): error oldText not found",
			"bash: git status → exit 0",
			"assistant: Done",
			"custom(pi-kit-continue): Resume the interrupted run.",
		].join("\n"),
	);
});

t("sessionSnapshot: an interrupted assistant names its stop reason; a bare call list stands without text; !! commands and non-message entries are skipped", () => {
	const s = sessionSnapshot([assistant("", [{ name: "bash", args: { command: "sleep 9" } }], "toolUse"), assistant("partial", [], "aborted"), bash("secret", 1, true), { type: "label", targetId: "x" } as SnapshotEntry]);
	assert.deepEqual(s.split("\n"), ["assistant: - [calls: bash(sleep 9)]", "assistant[aborted]: partial"]);
	assert.equal(sessionSnapshot([]), "");
	assert.equal(sessionSnapshot([{ type: "compaction", summary: "x" } as SnapshotEntry]), "");
});

t("sessionSnapshot: the last 12 entries only, and the oldest drop until the whole fits the char bound", () => {
	const many = Array.from({ length: 20 }, (_, i) => user(`m${i}`));
	assert.equal(sessionSnapshot(many).split("\n").length, 12);
	assert.match(sessionSnapshot(many).split("\n")[0]!, /m8$/); // entries 0–7 dropped
	const long = Array.from({ length: 12 }, (_, i) => user(`${i} ${"x".repeat(900)}`)); // 12 × ~300 chars > 6000
	const s = sessionSnapshot(long);
	assert.ok(s.length <= BTW_CONTEXT_CHARS, `got ${s.length}`);
	assert.match(s.split("\n")[0]!, /^user: \d /); // the oldest went first
	assert.match(s.split("\n").at(-1)!, /^user: 11 /); // the newest stayed
});

// --- the tracker and its line ----------------------------------------------------------------------

t("tracker: idle → running (since) → active tool (elapsed) → tool gone → idle; a new run starts clean", () => {
	const tr = createTracker();
	assert.deepEqual(tr.status(1000), { running: false, activeTools: [] });
	tr.on({ type: "agent_start", at: 1000 });
	assert.deepEqual(tr.status(4000), { running: true, sinceMs: 3000, activeTools: [] });
	tr.on({ type: "tool_execution_start", at: 4500, toolCallId: "c1", toolName: "bash", args: { command: "npm test" } });
	tr.on({ type: "tool_execution_start", at: 4600, toolCallId: "c2", toolName: "read", args: { path: "src/a.ts" } });
	assert.deepEqual(tr.status(10500), {
		running: true,
		sinceMs: 9500,
		activeTools: [
			{ name: "bash", summary: "npm test", elapsedMs: 6000 },
			{ name: "read", summary: "src/a.ts", elapsedMs: 5900 },
		],
	});
	tr.on({ type: "tool_execution_end", toolCallId: "c1" });
	assert.deepEqual(tr.status(10500).activeTools.map((x) => x.name), ["read"]);
	tr.on({ type: "agent_settled" });
	assert.deepEqual(tr.status(11000), { running: false, activeTools: [] });
	tr.on({ type: "agent_start", at: 20000 });
	tr.on({ type: "tool_execution_start", at: 20100, toolCallId: "c3", toolName: "bash", args: { command: "x" } });
	tr.on({ type: "agent_start", at: 30000 });
	assert.deepEqual(tr.status(30000), { running: true, sinceMs: 0, activeTools: [] }); // a new run clears the old call
});

t("statusLine: idle, running between steps, running with the active tool and its elapsed time", () => {
	assert.equal(statusLine({ running: false, activeTools: [] }), "idle — no agent run in progress");
	assert.equal(statusLine({ running: true, sinceMs: 84_000, activeTools: [] }), "running for 84s, no tool call active (model thinking or between steps)");
	assert.equal(statusLine({ running: true, sinceMs: 84_000, activeTools: [{ name: "bash", summary: "npm test", elapsedMs: 12_300 }] }), `running for 84s; active tool call: bash "npm test" (12s in)`);
	assert.equal(statusLine({ running: true, sinceMs: 1500, activeTools: [{ name: "read", summary: "a", elapsedMs: 1500 }] }), `running for 1.5s; active tool call: read "a" (1.5s in)`);
});

t("summarizeArgs: the command for bash, the path for the file tools, JSON otherwise — each one line and capped", () => {
	assert.equal(summarizeArgs("bash", { command: "npm test  &&   echo done" }), "npm test && echo done");
	assert.equal(summarizeArgs("read", { path: "src/a.ts", limit: 10 }), "src/a.ts");
	assert.equal(summarizeArgs("grep", { pattern: "x", cwd: "/tmp" }), `{"pattern":"x","cwd":"/tmp"}`);
	assert.equal(summarizeArgs("bash", { command: "x".repeat(500) }).length <= 121, true);
	assert.equal(summarizeArgs("codemode", "not an object"), "not an object");
	assert.equal(summarizeArgs("bash", null), "null");
});

// --- the probes ------------------------------------------------------------------------------------

t("PROBES is a closed table: every name has steps, every step a non-empty argv with no shell in it", () => {
	assert.deepEqual([...PROBE_NAMES], ["gpu", "cpu"]);
	assert.deepEqual(Object.keys(PROBES).sort(), ["cpu", "gpu"]);
	for (const name of PROBE_NAMES) {
		const steps = PROBES[name];
		assert.ok(steps !== undefined && steps.length > 0, name);
		for (const s of steps) {
			assert.ok(s.argv[0] !== undefined && s.argv[0] !== "", `${name}: empty argv`);
			assert.ok(!["sh", "bash", "zsh", "dash", "ksh"].includes(s.argv[0]!), `${name}: ${s.argv.join(" ")} shells`);
		}
	}
});

t("probeText: each step's command and output; a nonzero exit, a kill, and a truncation are named on the command line; the head survives the cap", () => {
	const ok: StepResult = { argv: ["cat", "/proc/loadavg"], stdout: "0.5 0.4 0.3 1/200 123\n", stderr: "", code: 0, killed: false, truncated: false };
	const missing: StepResult = { argv: ["nvidia-smi"], stdout: "", stderr: "nvidia-smi: not found", code: 127, killed: false, truncated: false };
	assert.equal(probeText("cpu", [ok]), "cpu:\n$ cat /proc/loadavg\n0.5 0.4 0.3 1/200 123");
	assert.equal(probeText("gpu", [missing]), "gpu:\n$ nvidia-smi  (exit 127)\nnvidia-smi: not found");
	const killed: StepResult = { argv: ["x"], stdout: "y".repeat(5000), stderr: "", code: 143, killed: true, truncated: true };
	const text = probeText("cpu", [killed]);
	assert.match(text, /^cpu:\n\$ x  \(exit 143, killed, output truncated\)\ny+\n…\[truncated\]$/);
	assert.ok(text.length <= PROBE_OUTPUT_CHARS + 60, `got ${text.length}`);
	assert.match(text, /…\[truncated\]$/);
	const silent: StepResult = { argv: ["true"], stdout: "", stderr: "", code: 0, killed: false, truncated: false };
	assert.equal(probeText("cpu", [silent]), "cpu:\n$ true");
});

// --- the request -----------------------------------------------------------------------------------

t("btwRequest: the question first, then the snapshot, status, and probe texts fenced after it; the titler's call options; no tools", () => {
	const r = btwRequest("  how is the current progress?  ", "user: fix the login bug", { running: true, sinceMs: 1000, activeTools: [] }, [["gpu", "gpu:\n$ nvidia-smi\n0, GPU, 95 %"]], 123);
	assert.equal(r.systemPrompt.split("\n").length, 1);
	assert.match(r.systemPrompt, /at most 90 words/);
	assert.deepEqual(r.messages, [
		{
			role: "user",
			content: [
				"how is the current progress?",
				"<session>\nuser: fix the login bug\n</session>",
				"<status>\nrunning for 1.0s, no tool call active (model thinking or between steps)\n</status>",
				'<probe name="gpu">\ngpu:\n$ nvidia-smi\n0, GPU, 95 %\n</probe>',
			].join("\n\n"),
			timestamp: 123,
		},
	]);
	assert.equal(r.maxTokens, BTW_MAX_TOKENS);
	assert.equal("tools" in r, false);
	assert.match(btwRequest("q", "", { running: false, activeTools: [] }, []).messages[0]!.content, /<session>\n\(empty\)\n<\/session>/);
});

t("answerText: the text blocks joined and trimmed; nothing else counts", () => {
	assert.equal(answerText([{ type: "text", text: " 90 words " }, { type: "thinking", text: "…" }, { type: "text", text: "more" }]), "90 words\nmore");
	assert.equal(answerText([{ type: "thinking" }]), "");
});

// --- the widget ------------------------------------------------------------------------------------

t("btwWidgetLines: two elements — the header naming the question with the dismissal hint, the body capped with a marker", () => {
	assert.deepEqual(btwWidgetLines("how is\nthe   progress?", "asking …"), ["pi-kit /btw how is the progress? → (bare /btw clears)", "asking …"]);
	const [head, body] = btwWidgetLines("q".repeat(200), "a".repeat(BTW_MAX_CHARS + 50));
	assert.equal(head, `pi-kit /btw ${"q".repeat(80)}… → (bare /btw clears)`);
	assert.ok(body!.startsWith("a".repeat(BTW_MAX_CHARS)) && body!.endsWith("\n…[truncated]"));
	assert.deepEqual(btwWidgetLines("", "idle"), ["pi-kit /btw → (bare /btw clears)", "idle"]);
});

t("btwFailureLine: a deadline names the key to raise, an error carries the message, an empty reply says so", () => {
	assert.equal(btwFailureLine("deadline", "", 30_000), "no answer within 30000 ms — raise btw.timeoutMs or pin a faster model");
	assert.equal(btwFailureLine("error", "429 rate limited", 30_000), "the btw model failed — 429 rate limited");
	assert.equal(btwFailureLine("error", "", 30_000), "the btw model failed — unknown error");
	assert.equal(btwFailureLine("empty", "", 30_000), "the btw model returned no text");
});

// --- the in-flight slot ----------------------------------------------------------------------------

t("createInFlightSlot: a new take aborts the previous holder, whose late answer is nobody's; release aborts and empties", () => {
	const slot = createInFlightSlot();
	const a = slot.take();
	assert.equal(a.controller.signal.aborted, false);
	assert.equal(a.isCurrent(), true);
	const b = slot.take();
	assert.equal(a.controller.signal.aborted, true);
	assert.equal(a.isCurrent(), false);
	assert.equal(b.isCurrent(), true);
	slot.release();
	assert.equal(b.controller.signal.aborted, true);
	assert.equal(b.isCurrent(), false);
	const c = slot.take();
	assert.equal(c.isCurrent(), true);
});

process.exit(failures === 0 ? 0 : 1);
