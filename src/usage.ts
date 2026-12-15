/**
 * Usage records for pi's `pi.appendUsage` — the spend of a background model
 * call the session's own messages do not carry (the titler's, `/btw`'s). Pure:
 * no host imports; the record is structurally pi's `UsageRecord` minus its note.
 */

/** The usage fields a record is judged by; the rest of pi-ai's `Usage` passes through untouched. */
export type UsageLike = { totalTokens: number; cost: { total: number } };

/** The record `pi.appendUsage` takes: `kind` names the call; the model and usage are the call's own. */
export type UsageRecord<T extends UsageLike = UsageLike> = { kind: string; provider: string; model: string; usage: T };

/**
 * The record for one finished call, or undefined when it spent nothing: pi's
 * breakdown hides zero rows, and an entry that counts nowhere is noise in the
 * session file. The usage object is the call's own, passed through.
 */
export function usageRecordFor<T extends UsageLike>(kind: string, source: { provider: string; model: string; usage: T }): UsageRecord<T> | undefined {
	if (source.usage.totalTokens === 0 && source.usage.cost.total === 0) return undefined;
	return { kind, provider: source.provider, model: source.model, usage: source.usage };
}
