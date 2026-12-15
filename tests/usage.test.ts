import assert from "node:assert/strict";
import { usageRecordFor } from "../src/usage.ts";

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

const usage = { input: 120, output: 7, cacheRead: 0, cacheWrite: 0, totalTokens: 127, cost: { input: 0.0001, output: 0.00001, cacheRead: 0, cacheWrite: 0, total: 0.00011 } };

t("a finished call books its model and usage under the kind", () => {
	const r = usageRecordFor("session_title", { provider: "zai", model: "glm-5.3-flash", usage });
	assert.deepEqual(r, { kind: "session_title", provider: "zai", model: "glm-5.3-flash", usage });
});

t("the usage object passes through as the call's own — pi-ai's extra fields ride along", () => {
	const full = { ...usage, reasoning: 19, cost: { ...usage.cost, totalFromProvider: false } };
	const r = usageRecordFor("btw", { provider: "zai", model: "glm-5.3-flash", usage: full });
	assert.equal(r?.usage, full);
	assert.equal(r?.usage.reasoning, 19);
});

t("a call that spent nothing books nothing — zero tokens and zero cost", () => {
	assert.equal(usageRecordFor("btw", { provider: "zai", model: "glm-5.3-flash", usage: { totalTokens: 0, cost: { total: 0 } } }), undefined);
});

t("tokens without cost still book — a free-tier call is real usage", () => {
	const r = usageRecordFor("btw", { provider: "zai", model: "glm-5.3-flash", usage: { totalTokens: 40, cost: { total: 0 } } });
	assert.equal(r?.usage.totalTokens, 40);
});

t("cost without tokens still books — a provider may report only billed cost", () => {
	const r = usageRecordFor("btw", { provider: "zai", model: "glm-5.3-flash", usage: { totalTokens: 0, cost: { total: 0.0002 } } });
	assert.equal(r?.usage.cost.total, 0.0002);
});

process.exit(failures === 0 ? 0 : 1);
