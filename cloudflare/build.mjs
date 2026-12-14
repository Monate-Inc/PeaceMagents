/* Copies ONLY the public site into dist/. Anything not listed here
   (private/, archives, SQL, tests, server code) can never be published. */
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, "dist");
const PUBLIC = ["index.html", "admin.html", "staff.html", "favicon.ico", "css", "js", "assets"];

// Reminder that can't be missed: never publish with the test phone number.
const contactsAreTest = /CONTACTS_ARE_TEST\s*=\s*true/.test(fs.readFileSync(path.join(root, "js/config.js"), "utf8"));
if (contactsAreTest && process.env.WRANGLER_COMMAND === "deploy") {
  console.error("\nSTOP: js/config.js still has the TEST WhatsApp number. Add the real numbers and Instagram, then set CONTACTS_ARE_TEST to false.\n");
  process.exit(1);
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out);
for (const item of PUBLIC) fs.cpSync(path.join(root, item), path.join(out, item), { recursive: true });

// One source of truth for headers: vercel.json.
const rules = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8")).headers;
const lines = rules
  .filter((rule) => !rule.source.startsWith("/api"))
  .flatMap((rule) => [rule.source.replace("(.*)", "*"), ...rule.headers.map((h) => `  ${h.key}: ${h.value}`)]);
fs.writeFileSync(path.join(out, "_headers"), `${lines.join("\n")}\n`);
console.log(`Built dist/ from: ${PUBLIC.join(", ")}`);
