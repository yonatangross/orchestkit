// Writes index.html next to this file. Every output shown on the page comes
// from a real run of the doctor script on a throwaway fixture.
// Run: node docs/feat--doctor-plugin-scopes/generate.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const check = path.join(here, '../../src/skills/doctor/scripts/check-plugin-scopes.cjs');

const records = [
  ['One copy', [['user', '12.4.0']]],
  ['Older project copy first', [['project', '12.2.1'], ['user', '12.4.0']]],
  ['Newer user copy first', [['user', '12.4.0'], ['project', '12.2.1']]],
  ['Same version twice', [['user', '12.4.0'], ['project', '12.4.0']]],
];
const updates = [['Auto-update on', true], ['Auto-update off', false]];
const guards = [['ork-guards not installed', null], ['installed and enabled', true], ['installed, not enabled', false]];

function output(copies, autoUpdate, guardState) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-demo-')));
  try {
    const config = path.join(tmp, 'home', '.claude');
    const project = path.join(tmp, 'project');
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });
    fs.mkdirSync(path.join(config, 'plugins'), { recursive: true });
    const record = (name, [scope, version]) => {
      const installPath = path.join(config, 'plugins', 'cache', name, version);
      fs.mkdirSync(path.join(installPath, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(path.join(installPath, '.claude-plugin', 'plugin.json'), '{}');
      return { scope, version, installPath, ...(scope === 'user' ? {} : { projectPath: project }) };
    };
    const plugins = { 'ork@orchestkit': copies.map((c) => record('ork', c)) };
    const enabledPlugins = { 'ork@orchestkit': true };
    if (guardState !== null) {
      plugins['ork-guards@orchestkit'] = [record('ork-guards', ['user', '1.0.0'])];
      if (guardState) enabledPlugins['ork-guards@orchestkit'] = true;
    }
    const write = (file, data) => fs.writeFileSync(path.join(config, file), JSON.stringify(data));
    write('plugins/installed_plugins.json', { version: 2, plugins });
    write('plugins/known_marketplaces.json', { orchestkit: { autoUpdate } });
    write('settings.json', { enabledPlugins });
    let text;
    try {
      text = execFileSync(process.execPath, [check, '--project-dir', project, '--managed-settings', path.join(tmp, 'none.json')],
        { env: { PATH: process.env.PATH, HOME: path.join(tmp, 'home') }, encoding: 'utf8' });
    } catch (e) {
      text = e.stdout;
    }
    if (!text || text.includes(tmp)) throw new Error('empty output, or output that names a fixture path');
    return text.trimEnd();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const runs = {};
records.forEach(([, copies], r) => updates.forEach(([, auto], u) => guards.forEach(([, state], g) => {
  runs[`${r}${u}${g}`] = output(copies, auto, state);
})));

const data = JSON.stringify({
  groups: [
    ['Install records, in file order', records.map(([label, c]) => [label, c.map((x) => x.join(' ')).join(', then ')])],
    ['Marketplace setting', updates.map(([label]) => [label, ''])],
    ['Guard plugin', guards.map(([label]) => [label, ''])],
  ],
  runs,
}).replace(/</g, '\\u003c');

const page = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>What /ork:doctor says about plugin copies and guards</title>
<meta name="description" content="Pick install records, the auto-update setting and the guard plugin state, and read the doctor output for them.">
<style>
:root{font:17px/1.55 system-ui,sans-serif;color:#172b32;background:#f8faf8;color-scheme:light}
main{max-width:820px;margin:auto;padding:5vw 4vw}h1{font-size:clamp(1.7rem,4.5vw,2.4rem);line-height:1.15;letter-spacing:-.02em}
fieldset{border:0;padding:0;margin:0 0 1rem}legend{font-weight:600;margin-bottom:.3rem}
button{font:inherit;padding:.45rem .7rem;margin:0 .4rem .4rem 0;border:1px solid #06694e;background:#fff;color:#172b32;border-radius:.3rem;cursor:pointer}
button[aria-pressed=true]{background:#06694e;color:#fff}
pre{background:#172b32;color:#e1efe9;padding:1rem;border-radius:.3rem;white-space:pre-wrap;overflow-wrap:anywhere;font-size:.82rem}
small{color:#4a5f66}
textarea{width:100%;font:.82rem ui-monospace,monospace;margin-top:.5rem}
</style>
<main>
<h1>What /ork:doctor says about plugin copies and guards</h1>
<p><strong>Historical.</strong> Recorded with 12.4.0 on 23 December 2026. The move of the command guards to a separate plugin was withdrawn. 13.0.0 removed the guards, and today's doctor prints other text.</p>
<p>Pick a setup. The text below is what the doctor script printed for it on a throwaway folder.</p>
<div id="pick"></div>
<p id="records"><small></small></p>
<pre id="out" aria-live="polite"></pre>
<button id="copy" type="button">Copy as prompt</button>
<textarea id="fallback" hidden readonly rows="8" aria-label="Prompt text to copy by hand"></textarea>
</main>
<script>
const data = ${data};
const picked = [1, 0, 0];
const pick = document.getElementById("pick");
function show() {
  document.getElementById("out").textContent = data.runs[picked.join("")];
  document.querySelector("#records small").textContent = "Records: " + data.groups[0][1][picked[0]][1];
  document.getElementById("copy").textContent = "Copy as prompt";
  document.getElementById("fallback").hidden = true;
  [...pick.children].forEach((set, g) => set.querySelectorAll("button").forEach((b, i) => b.setAttribute("aria-pressed", picked[g] === i)));
}
data.groups.forEach(([name, options], g) => {
  const set = document.createElement("fieldset");
  const legend = document.createElement("legend");
  legend.textContent = name;
  set.append(legend);
  options.forEach(([label], i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.onclick = () => { picked[g] = i; show(); };
    set.append(b);
  });
  pick.append(set);
});
document.getElementById("copy").onclick = async (event) => {
  const button = event.target;
  const text = "Explain this /ork:doctor output and what I should do:\\n\\n" + document.getElementById("out").textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
  } catch {
    const box = document.getElementById("fallback");
    box.value = text;
    box.hidden = false;
    box.select();
    button.textContent = "Select and copy the text below";
  }
};
show();
</script>
</html>
`;
fs.writeFileSync(path.join(here, 'index.html'), page);
console.log(`wrote index.html with ${Object.keys(runs).length} runs`);
