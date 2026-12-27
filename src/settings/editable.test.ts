import { describe, it } from "node:test";

import { DEFAULT_CONFIG, validateConfig } from "../config.ts";
import { equal, throwsMatching } from "../core/testing.ts";
import { deepMerge, fieldValues, mergeOverrides, readPath, SETTING_FIELDS } from "./editable.ts";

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
    const config = deepMerge(DEFAULT_CONFIG, mergeOverrides({}, DEFAULT_CONFIG, { "risk.leverage": 2, "deepAnalysis.effort": "medium" }));
    validateConfig(config);
    equal(config.risk.leverage, 2);
    equal(config.deepAnalysis.effort, "medium");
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
    throwsMatching(() => mergeOverrides({}, DEFAULT_CONFIG, { "deepAnalysis.effort": "extreme" }), /must be one of/);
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
