import { describe, it } from "node:test";

import { DEFAULT_CONFIG, validateConfig } from "../config.ts";
import { equal, throwsMatching } from "../core/testing.ts";
import { AI_NAMES, AI_TITLES } from "../data/ai.ts";
import { deepMerge, fieldValues, mergeOverrides, readPath, SETTING_FIELDS, upgradeOverrides } from "./editable.ts";

describe("SETTING_FIELDS", () => {
  it("points every field at a real setting of the right type", () => {
    for (const f of SETTING_FIELDS) {
      const value = readPath(DEFAULT_CONFIG, f.path);
      const expected = f.kind === "boolean" ? "boolean" : f.kind === "choice" ? "string" : "number";
      equal(typeof value, expected, `${f.path} is ${typeof value}`);
    }
  });

  it("lists defaults that are inside their own ranges", () => {
    for (const f of SETTING_FIELDS) {
      const value = readPath(DEFAULT_CONFIG, f.path);
      if (typeof value !== "number") continue;
      equal(f.min === undefined || value >= f.min, true, `${f.path} below min`);
      equal(f.max === undefined || value <= f.max, true, `${f.path} above max`);
    }
  });

  it("names every choice, where it names any", () => {
    for (const f of SETTING_FIELDS) if (f.choiceNames !== undefined) equal(Object.keys(f.choiceNames), [...(f.choices ?? [])], f.path);
  });

  it("gives Claude and Codex the same settings, with the same start", () => {
    const [claude, codex] = AI_NAMES.map((ai) =>
      SETTING_FIELDS.filter((f) => f.section === AI_TITLES[ai]).map((f) => ({ ...f, path: f.path.replace(`ai.${ai}.`, ""), section: "", help: "", label: f.label.replace(AI_TITLES[ai], "it"), choices: f.path.endsWith(".model") ? [] : f.choices, choiceNames: null })),
    );
    equal(claude, codex);
    equal(claude?.map((f) => f.path), Object.keys(DEFAULT_CONFIG.ai.claude).sort((a, b) => ["enabled", "effort", "model", "maxWebSearches", "standoutMinConviction"].indexOf(a) - ["enabled", "effort", "model", "maxWebSearches", "standoutMinConviction"].indexOf(b)));
    equal(SETTING_FIELDS.filter((f) => f.path.startsWith("ai.")).length, 10);
    equal([DEFAULT_CONFIG.ai.claude, DEFAULT_CONFIG.ai.codex].map(({ model: _model, ...rest }) => rest)[0], [DEFAULT_CONFIG.ai.claude, DEFAULT_CONFIG.ai.codex].map(({ model: _model, ...rest }) => rest)[1]);
  });

  it("offers the standard model first", () => {
    for (const ai of AI_NAMES) equal(SETTING_FIELDS.find((f) => f.path === `ai.${ai}.model`)?.choices?.[0], DEFAULT_CONFIG.ai[ai].model);
  });

  it("puts little in front of the owner: the money, the risk, and two choices per AI", () => {
    equal(SETTING_FIELDS.filter((f) => f.basic).map((f) => f.path), [
      "risk.equity", "risk.riskPerTradePct", "dipRisk.equity", "dipRisk.riskPerTradePct",
      "ai.claude.enabled", "ai.claude.effort", "ai.codex.enabled", "ai.codex.effort", "trends.equity", "trends.riskPerTradePct",
    ]);
  });
});

describe("upgradeOverrides", () => {
  it("moves Claude's settings of an older file, and leaves the rest where it was", () => {
    const old = { deepAnalysis: { enabled: false, effort: "max", maxWebSearches: 2, pageConfirmAt: 0.8 }, trends: { effort: "low", maxWebSearches: 6, equity: 5_000 }, risk: { equity: 9_000 } };
    const now = upgradeOverrides(old);
    equal(now, { deepAnalysis: { pageConfirmAt: 0.8 }, trends: { equity: 5_000 }, risk: { equity: 9_000 }, ai: { claude: { enabled: false, effort: "high", maxWebSearches: 2 } } });
    validateConfig(deepMerge(DEFAULT_CONFIG, now));
    equal(upgradeOverrides(now), now);
  });
  it("leaves a file without them alone", () => {
    const file = { risk: { equity: 9_000 } };
    equal(upgradeOverrides(file), file);
  });
});

describe("mergeOverrides", () => {
  it("stores only what changed", () => {
    const out = mergeOverrides({}, DEFAULT_CONFIG, { "risk.equity": 25_000, "risk.leverage": 2 });
    equal(out, { risk: { equity: 25_000, leverage: 2 } });
  });

  it("keeps the two accounts apart, with the Corrections account's own wider limits", () => {
    const out = mergeOverrides({}, DEFAULT_CONFIG, { "dipRisk.riskPerTradePct": 5, "dipRisk.targetR.0": 4, "dipRisk.targetR.1": 5.5 });
    equal(out, { dipRisk: { riskPerTradePct: 5, targetR: [4, 5.5] } });
    throwsMatching(() => mergeOverrides({}, DEFAULT_CONFIG, { "risk.riskPerTradePct": 5 }), /at most 3/);
    const labels = (section: string) => SETTING_FIELDS.filter((f) => f.section === section).map((f) => f.label);
    equal(labels("Corrections account"), [...labels("Account"), ...labels("Trade plan")]);
  });

  it("keeps earlier overrides", () => {
    const out = mergeOverrides({ funnel: { maxToJev: 20 } }, DEFAULT_CONFIG, { "risk.equity": 5_000 });
    equal(out, { funnel: { maxToJev: 20 }, risk: { equity: 5_000 } });
  });

  it("writes a whole list when one of its items changes", () => {
    const one = mergeOverrides({}, DEFAULT_CONFIG, { "risk.targetR.0": 2.5 });
    equal(one, { risk: { targetR: [2.5, 3.5] } });
    const both = mergeOverrides({}, DEFAULT_CONFIG, { "risk.targetR.0": 2.5, "risk.targetR.1": 4 });
    equal(both, { risk: { targetR: [2.5, 4] } });
  });

  it("produces a config that merges and validates", () => {
    const config = deepMerge(DEFAULT_CONFIG, mergeOverrides({}, DEFAULT_CONFIG, { "risk.leverage": 2, "ai.codex.effort": "high" }));
    validateConfig(config);
    equal(config.risk.leverage, 2);
    equal([config.ai.codex.effort, config.ai.claude.effort], ["high", "medium"]);
    equal(fieldValues(config)["risk.leverage"], 2);
  });

  it("refuses fields that are not editable", () => {
    throwsMatching(() => mergeOverrides({}, DEFAULT_CONFIG, { "technical.benchmark": "X" }), /cannot be changed/);
    throwsMatching(() => mergeOverrides({}, DEFAULT_CONFIG, { "risk.__proto__": 1 }), /cannot be changed/);
  });

  it("enforces types and ranges", () => {
    throwsMatching(() => mergeOverrides({}, DEFAULT_CONFIG, { "risk.leverage": 5 }), /at most 4/);
    throwsMatching(() => mergeOverrides({}, DEFAULT_CONFIG, { "risk.leverage": 0.5 }), /at least 1/);
    throwsMatching(() => mergeOverrides({}, DEFAULT_CONFIG, { "risk.maxOpenPositions": 2.5 }), /whole number/);
    throwsMatching(() => mergeOverrides({}, DEFAULT_CONFIG, { "risk.equity": "10000" }), /must be a number/);
    throwsMatching(() => mergeOverrides({}, DEFAULT_CONFIG, { "funnel.jevAffectsRanking": 1 }), /on or off/);
    throwsMatching(() => mergeOverrides({}, DEFAULT_CONFIG, { "ai.claude.effort": "extreme" }), /must be one of/);
  });
});

describe("validateConfig on edited values", () => {
  it("rejects a minimum reward nothing could meet", () => {
    const config = deepMerge(DEFAULT_CONFIG, mergeOverrides({}, DEFAULT_CONFIG, { "risk.minRewardToRisk": 3 }));
    throwsMatching(() => validateConfig(config), /cannot exceed the first target/);
  });

  it("rejects a stretch target inside the first target", () => {
    const config = deepMerge(DEFAULT_CONFIG, mergeOverrides({}, DEFAULT_CONFIG, { "risk.targetR.1": 1.5 }));
    throwsMatching(() => validateConfig(config), /stretch target/);
  });
});

describe("deepMerge", () => {
  it("rejects keys the defaults do not have", () => {
    throwsMatching(() => deepMerge(DEFAULT_CONFIG, { risk: { equityy: 1 } }), /Unknown setting config.risk.equityy/);
  });
});
