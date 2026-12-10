// Builds anonymous-error-text.html: the shipped stripAddressDetails (lib/analytics-consent-gate.ts) transpiled and
// embedded in the page, so every output cell is the function's own answer, run in the browser. Run from docs/site:
//   node ../fix--privacy-token-cut-before-path/build-page.mjs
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
	["a stack frame", "at fn (https://orchestkit.dev/docs?q=review%20sample:12:5)"],
	["a query with a fragment", "failed to fetch /api/search?q=CURRENT#top"],
	["an address inside a query value", "x?next=https://example.test/team/demo?q=sample#F"],
	["credentials in a URL", "https://demo:sample@example.test/a?q=x"],
	["two URLs with credentials in one token", "https://a:b@x.test/p,https://c:SECRET@y.test/q"],
	["an e-mail in free text", "mail me@example.test now"],
	["an OData query", "https://x.test/odata/Users?$filter=SECRET"],
	["an IPv6 host with a fragment", "[::1]:8080#sample"],
	["regex text (cut too, accepted)", "(?:yes/no)?$"],
];

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="ork-lab-analytics" content="off">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>What an anonymous error report keeps of an address</title>
<meta name="description" content="Every whitespace token of an anonymous error report is cut at its first ? or #, and credentials are removed. The shipped function runs in this page.">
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
<h1>What an anonymous error report keeps of an address</h1>
<p>Without full consent (no choice, Decline, Do Not Track or Global Privacy Control) the error reporter sends message, stack and name through one rule: every whitespace token is cut at its first <code>?</code> or <code>#</code>, the wrapping punctuation and a trailing <code>:line:column</code> after the mark are kept, and the user name and password of any URL, or a bare <code>user@</code> before a host, are removed. Nothing is classified as an address, so regex text and ratios are cut too. That is accepted in an anonymous debug report.</p>
<p>The function that runs on this page is the shipped <code>stripAddressDetails</code>, transpiled from the source; a test fails if the copy below and the source differ. Type your own text:</p>
<textarea id="free" aria-label="Text to clean">failed https://demo:sample@example.test/docs?q=secret#top for me@example.test</textarea>
<p>Sent: <code id="freeOut"></code></p>
<table>
  <thead><tr><th>Case</th><th>Text in</th><th>Text sent</th></tr></thead>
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
  const run = mod.stripAddressDetails;
  const cell = (t) => { const c = document.createElement("td"); const k = document.createElement("code"); k.textContent = t; c.appendChild(k); return c; };
  const rows = document.getElementById("rows");
  for (const [name, input] of CASES) {
    const tr = document.createElement("tr");
    const n = document.createElement("td"); n.textContent = name;
    tr.append(n, cell(input), cell(run(input)));
    rows.appendChild(tr);
  }
  const free = document.getElementById("free");
  const out = document.getElementById("freeOut");
  const draw = () => { out.textContent = run(free.value); };
  free.addEventListener("input", draw);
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
