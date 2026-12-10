// Builds anonymous-error-text.html: the shipped anonymousErrorType, anonymousMessageHash and anonymousStack (lib/analytics-consent-gate.ts) transpiled and
// embedded in the page, so every output cell is the function's own answer, run in the browser. Run from docs/site:
//   node ../fix--privacy-preexisting-leaks-main/build-page.mjs
// enforced by docs/site/__tests__/playground-anonymous-error-text.test.ts: it fails when the embedded copy and the
// source diverge.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, "../site");
const require = createRequire(path.join(site, "package.json"));
const { transformSync } = require("esbuild");

export function shippedCode() {
	const source = fs.readFileSync(path.join(site, "lib/analytics-consent-gate.ts"), "utf8");
	return transformSync(source, { loader: "ts", format: "esm", target: "es2022" }).code;
}

const CASES = [
	["a Chromium frame with a query", "TypeError", "failed for me@example.test", "TypeError: failed\n    at fn (https://orchestkit.dev/_next/static/chunks/app-1a2b.js?v=SECRET:12:5)"],
	["an address in the message", "Error", "failed to fetch /api/search?q=CURRENT#top", "    at https://orchestkit.dev/people/me@example.test/page.js#frag:3:4"],
	["credentials in a URL", "Load /docs?q=x", "https://demo:sample@example.test/a?q=x", "fn@https://orchestkit.dev/a/b.js:7:9"],
	["an Authorization header", "RangeError", "Authorization: Bearer review_fixture", ""],
	["an encoded e-mail in a frame", "Error", "see /people/me%40example.test", "    at https://x.test/people/me%40example.test:5:6"],
];

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="ork-lab-analytics" content="off">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>What an anonymous error report keeps</title>
<meta name="description" content="An anonymous error report sends no free text: the error type, a short hash of the message and the stack as file:line frames. The shipped functions run in this page.">
<style>
:root { color-scheme: light dark; --line: #8884; }
body { font: 16px/1.5 ui-sans-serif, system-ui, sans-serif; max-width: 62rem; margin: 2rem auto; padding: 0 1rem; }
h1 { font-size: 1.5rem; }
table { border-collapse: collapse; width: 100%; margin: 1rem 0; }
th, td { border: 1px solid var(--line); padding: .5rem .6rem; text-align: left; vertical-align: top; }
code, textarea { font: 13px ui-monospace, Menlo, monospace; word-break: break-all; }
textarea { width: 100%; min-height: 4rem; box-sizing: border-box; }
</style>
</head>
<body>
<h1>What an anonymous error report keeps</h1>
<p>Without full consent (no choice, Decline, Do Not Track or Global Privacy Control) an error report sends no free text: the error <strong>type</strong> (a plain identifier such as <code>TypeError</code>, else <code>Error</code>), a short <strong>hash</strong> of the message so the same error groups together, and the stack as <strong>file:line</strong> frames (file name only, no directory, no query, no column, at most 50). The three functions that run on this page are the shipped ones, transpiled from the source; a test fails if the copy below and the source differ. Type your own error:</p>
<p><label>Name <input id="name" value="TypeError" aria-label="Error name"></label></p>
<textarea id="message" aria-label="Error message">failed https://demo:sample@example.test/docs?q=secret#top for me@example.test</textarea>
<textarea id="stack" aria-label="Error stack">TypeError: failed
    at fn (https://orchestkit.dev/_next/static/chunks/app-1a2b.js?v=SECRET:12:5)</textarea>
<p>Sent: <code id="freeOut"></code></p>
<table>
  <thead><tr><th>Case</th><th>Name, message and stack in</th><th>Sent</th></tr></thead>
  <tbody id="rows"></tbody>
</table>
<p>After Allow the text is sent as it is, cut to 500 characters (2000 for a stack).</p>
<script type="text/plain" id="shipped">
${shippedCode()}</script>
<script>
const CASES = ${JSON.stringify(CASES)};
(async () => {
  const code = document.getElementById("shipped").textContent;
  const mod = await import(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
  const report = (name, message, stack) => JSON.stringify({ name: mod.anonymousErrorType(name), message: mod.anonymousMessageHash(message), stack: mod.anonymousStack(stack) });
  const cell = (t) => { const c = document.createElement("td"); const k = document.createElement("code"); k.textContent = t; c.appendChild(k); return c; };
  const rows = document.getElementById("rows");
  for (const [label, name, message, stack] of CASES) {
    const tr = document.createElement("tr");
    const n = document.createElement("td"); n.textContent = label;
    tr.append(n, cell(JSON.stringify({ name, message, stack })), cell(report(name, message, stack)));
    rows.appendChild(tr);
  }
  const fields = ["name", "message", "stack"].map((id) => document.getElementById(id));
  const out = document.getElementById("freeOut");
  const draw = () => { out.textContent = report(fields[0].value, fields[1].value, fields[2].value); };
  fields.forEach((f) => f.addEventListener("input", draw));
  draw();
})();
</script>
</body>
</html>
`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	fs.writeFileSync(path.join(here, "anonymous-error-text.html"), html);
	console.log("wrote anonymous-error-text.html");
}
