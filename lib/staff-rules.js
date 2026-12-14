/* Rules shared by the server, the tests and the local preview. No network, no database. */

export const clean = (value, max = 200) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** +263… from 077…, 263… or +263…; numbers from other countries need their +. Null if it isn't a phone. */
export function normalisePhone(value) {
  const raw = clean(value, 40).replace(/[\s().-]/g, "");
  if (!/^\+?\d{7,15}$/.test(raw)) return null;
  if (raw.startsWith("+")) return raw;
  if (raw.startsWith("263")) return `+${raw}`;
  if (raw.startsWith("0")) return `+263${raw.slice(1)}`;
  return null;
}

export function passwordProblem(password) {
  if (typeof password !== "string" || password.length < 8) return "Use a password of at least 8 characters.";
  if (password.length > 72) return "Use a password of at most 72 characters.";
  return "";
}
