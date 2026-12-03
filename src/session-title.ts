/**
 * pi-kit session titles — the second manifest entry (docs/api.md, Session
 * titles): one background model call per interactive session names it from the
 * first user prompt, so /resume lists a title instead of a pasted paragraph.
 * The model is the configured one — `sessionTitle.model` is required at load
 * (a missing one is the config error the gate entry's fence reports); nothing
 * is ever chosen on the user's behalf. The call is fired, never awaited by the
 * run; it runs once per session id per process and never overwrites a name —
 * checked at trigger and again at set time, a name set by hand while the call
 * is in flight aborts it. A config error registers nothing: the gate entry's
 * fence owns the abort.
 */

import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfig, type SessionTitleConfig } from "./config.ts";
import * as F from "./format.ts";
import { cleanTitle, firstUserPrompt, resolveTitleModel, titleRequest } from "./title.ts";

export default function (pi: ExtensionAPI) {
	let st: SessionTitleConfig;
	try {
		st = loadConfig().sessionTitle;
	} catch {
		return;
	}

	let currentSid = "";
	/** The one in-flight call — `session_shutdown` and a hand-set name abort through its controller. */
	let inflight: { sid: string; controller: AbortController } | null = null;
	const attempted = new Set<string>();

	const notify = (ctx: ExtensionContext, reason: string): void => {
		try {
			ctx.ui.notify(F.sessionTitleFailedNotice(reason), "warning");
		} catch {
			/* a replaced session's context — nothing to tell */
		}
	};

	pi.on("session_start", (_event, ctx) => {
		currentSid = ctx.sessionManager.getSessionId() ?? "";
	});
	pi.on("session_shutdown", () => {
		// The captured pi/ctx go stale once the session is replaced — the call is cut before that.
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

	/** The background call: resolve the model, ask, sanitize, set — every failure is one warning naming the fix. */
	async function title(sid: string, prompt: string, controller: AbortController, ctx: ExtensionContext): Promise<void> {
		// Claims the call's result slot: false once it stopped being the in-flight call of the current session
		// (shutdown or a hand-set name cleared the handle) — then its outcome is nobody's to report.
		const settle = (): boolean => {
			if (inflight === null || inflight.controller !== controller || sid !== currentSid) return false;
			inflight = null;
			return true;
		};

		const pick = resolveTitleModel<Model<Api>>(st, (m) => ctx.modelRegistry.hasConfiguredAuth(m), (p, id) => ctx.modelRegistry.find(p, id));
		if (!pick.ok) {
			if (settle()) notify(ctx, pick.reason);
			return;
		}
		const name = `${pick.model.provider}/${pick.model.id}`;
		const req = titleRequest(st, prompt);
		const timer = setTimeout(() => controller.abort(), st.timeoutMs);
		timer.unref();
		let result;
		try {
			result = await ctx.modelRegistry.streamSimple(pick.model, req, { signal: controller.signal, reasoning: "minimal", maxTokens: req.maxTokens, cacheRetention: "none" }).result();
		} catch (e) {
			clearTimeout(timer);
			if (settle()) notify(ctx, `the title model (${name}) threw — ${(e as Error).message}`);
			return;
		}
		clearTimeout(timer);
		if (!settle()) return;
		// Live and aborted can only be the deadline: every other abort cleared the handle first.
		if (result.stopReason === "aborted") {
			notify(ctx, `the title model (${name}) did not answer within ${st.timeoutMs} ms — raise sessionTitle.timeoutMs or pin a faster model`);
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
		const title = cleanTitle(text, st.maxLength);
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

	pi.on("before_agent_start", (event, ctx) => {
		// Interactive sessions only (TUI and RPC) — print/JSON runs have nothing to browse back to.
		if (event.messageType !== "user" || !ctx.hasUI) return;
		const sid = ctx.sessionManager.getSessionId() ?? "";
		if (sid === "" || attempted.has(sid) || pi.getSessionName() !== undefined) return;
		// The prompt starting the run is persisted after this event — a fresh session has no user
		// message on its branch yet; a resumed or forked one is titled from its first.
		const prompt = firstUserPrompt(ctx.sessionManager.getBranch()) ?? event.prompt;
		if (prompt.trim() === "") return;
		attempted.add(sid);
		const controller = new AbortController();
		inflight = { sid, controller };
		void title(sid, prompt, controller, ctx);
	});
}
