import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);

const PATTERNS = [
  ["OpenRouter or OpenAI-style key", /\bsk-(or-v1-)?[A-Za-z0-9_-]{24,}/],
  ["TrueFoundry key", /\btfy_(pat|sk)_[A-Za-z0-9_-]{20,}/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{30,}/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["filled-in key variable", /^[ \t]*[A-Z_]*(API_KEY|TOKEN|SECRET)[ \t]*=[ \t]*[^\s#$"'{<][^\s#]{12,}/m],
  ["JWT-style token (TrueFoundry and similar keys)", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["bearer token", /Bearer\s+[A-Za-z0-9._-]{32,}/],
];
const BANNED = [/^\.env$/, /(^|\/)\.env\.(local|prod|production)$/, /^config\/models\.json$/, /^\.trueforge\//, /\.pem$/];

const problems = [];
for (const f of files) {
  if (BANNED.some((re) => re.test(f))) { problems.push(`${f}: this file must never be committed`); continue; }
  let size;
  try { size = statSync(join(ROOT, f)).size; } catch { continue; }
  if (size > 2_000_000 || /\.(png|jpg|jpeg|gif|webp|pdf|ico|lock)$/i.test(f) || f === "package-lock.json") continue;
  const text = readFileSync(join(ROOT, f), "utf8");
  for (const [name, re] of PATTERNS) if (re.test(text)) problems.push(`${f}: looks like a ${name}`);
}
for (const p of problems) console.log(`FAIL  ${p}`);
console.log(problems.length ? `${problems.length} possible secret(s) in ${files.length} files. Remove them before pushing.` : `No keys, tokens or secret files in ${files.length} files that git would publish.`);
process.exit(problems.length ? 1 : 0);
