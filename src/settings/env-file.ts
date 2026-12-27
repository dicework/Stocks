/**
 * Editing secrets in .env without disturbing anything else in it.
 *
 * Values are restricted to the characters API keys actually use. That is what
 * stops a pasted value from smuggling a second line (and a second variable) into
 * the file.
 */

const SECRET_PATTERN = /^[A-Za-z0-9_\-.:]{8,300}$/;

export function validateSecret(name: string, value: string): string {
  const trimmed = value.trim();
  if (!SECRET_PATTERN.test(trimmed)) {
    throw new Error(`${name} does not look like an API key: use 8-300 letters, digits, "_", "-", "." or ":" with no spaces`);
  }
  return trimmed;
}

/** Enough of a key to recognise it, never enough to use it. */
export function maskSecret(value: string): string {
  if (value.length <= 16) return "••••";
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}

const ASSIGNMENT = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;

/**
 * Returns `text` with each named variable set to its new value, or emptied when
 * the value is null. Existing lines are edited in place; missing ones are
 * appended. Comments and unrelated lines are left exactly as they were.
 */
export function applyEnvUpdates(text: string, updates: Readonly<Record<string, string | null>>): string {
  const pending = new Map(Object.entries(updates));
  const lines = text.length === 0 ? [] : text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  const out = lines.map((line) => {
    const name = ASSIGNMENT.exec(line)?.[1];
    if (name === undefined || !pending.has(name)) return line;
    const value = pending.get(name) ?? "";
    pending.delete(name);
    return `${name}=${value ?? ""}`;
  });
  for (const [name, value] of pending) out.push(`${name}=${value ?? ""}`);
  return `${out.join("\n")}\n`;
}
