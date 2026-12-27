import { describe, it } from "node:test";

import { equal, throwsMatching } from "../core/testing.ts";
import { applyEnvUpdates, maskSecret, validateSecret } from "./env-file.ts";

const sample = `# Secrets
TYPESAFE_API_KEY=old_key_value_123

# Claude
ANTHROPIC_API_KEY=
# PORT=8787
`;

describe("applyEnvUpdates", () => {
  it("replaces a value in place and keeps every other line", () => {
    const out = applyEnvUpdates(sample, { TYPESAFE_API_KEY: "new_key_value_456" });
    equal(out, sample.replace("old_key_value_123", "new_key_value_456"));
  });

  it("fills an empty variable", () => {
    const out = applyEnvUpdates(sample, { ANTHROPIC_API_KEY: "sk-ant-api03-abc" });
    equal(out.includes("\nANTHROPIC_API_KEY=sk-ant-api03-abc\n"), true);
  });

  it("empties a variable when given null", () => {
    const out = applyEnvUpdates(sample, { TYPESAFE_API_KEY: null });
    equal(out.includes("\nTYPESAFE_API_KEY=\n"), true);
  });

  it("appends a variable the file does not have yet", () => {
    equal(applyEnvUpdates("A=1\n", { B: "2" }), "A=1\nB=2\n");
    equal(applyEnvUpdates("", { B: "2" }), "B=2\n");
  });

  it("does not touch commented-out assignments", () => {
    const out = applyEnvUpdates(sample, { PORT: "9000" });
    equal(out.includes("# PORT=8787"), true);
    equal(out.endsWith("PORT=9000\n"), true);
  });

  it("normalises Windows line endings", () => {
    equal(applyEnvUpdates("A=1\r\nB=2\r\n", { A: "3" }), "A=3\nB=2\n");
  });
});

describe("validateSecret", () => {
  it("accepts real-looking keys and trims whitespace", () => {
    equal(validateSecret("K", "  apikey_2101abc_def  "), "apikey_2101abc_def");
    equal(validateSecret("K", "sk-ant-api03-AbC-123_x"), "sk-ant-api03-AbC-123_x");
  });

  it("rejects anything that could inject another line or variable", () => {
    throwsMatching(() => validateSecret("K", "abcdefgh\nEVIL=1"), /does not look like an API key/);
    throwsMatching(() => validateSecret("K", "abc def ghi jkl"), /does not look like an API key/);
    throwsMatching(() => validateSecret("K", "abcdefgh#comment"), /does not look like an API key/);
    throwsMatching(() => validateSecret("K", "short"), /does not look like an API key/);
  });
});

describe("maskSecret", () => {
  it("shows only the ends of a long key", () => {
    equal(maskSecret("apikey_2101234567890abcdef9009"), "apikey_2…9009");
  });

  it("hides a short value completely", () => {
    equal(maskSecret("abcdefgh"), "••••");
  });
});
