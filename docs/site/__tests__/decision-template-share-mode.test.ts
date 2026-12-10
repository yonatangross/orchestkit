import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

// The decision page template runs in two modes. Build mode emits a null island
// and fetches ./spec.json, so render() runs after an await. Share mode (share.py)
// bakes the spec into the island, so render() runs synchronously inside the
// async IIFE, before any top-level `const` below it is initialised. An outer
// `const` that esc() reads is then in its temporal dead zone and the first
// escaped character throws a ReferenceError (the 517ff282 review, MUST 1).
// tests/skills/decision is string level only and let that through, so this
// executes the real template in share mode.

const REPO = resolve(__dirname, "../../..");
const TEMPLATE =
  process.env.DECISION_TEMPLATE ??
  resolve(REPO, "src/skills/assess/scripts/decision/templates/index.template.html");
const FIXTURE = resolve(REPO, "tests/skills/decision/fixtures/canonical-spec.json");

const TOPIC = `Pick <b>a</b> store & "more" it's`;

async function renderShareMode() {
  const spec = JSON.parse(readFileSync(FIXTURE, "utf8"));
  spec.topic = TOPIC;
  const island = JSON.stringify(spec).replace(/</g, "\\u003c");
  const html = readFileSync(TEMPLATE, "utf8").replace(
    'id="inline-spec">null<',
    `id="inline-spec">${island}<`,
  );
  const win = new Window({ url: "http://localhost/" });
  const errors: string[] = [];
  win.addEventListener("error", (e: { message?: string }) =>
    errors.push(String(e.message ?? e)),
  );
  win.document.documentElement.innerHTML = html;
  const code = [...html.matchAll(/<script>\n([\s\S]*?)<\/script>/g)]
    .map((m) => m[1])
    .join("\n");
  const settled = win.eval(`${code}\n;0`);
  void settled;
  await new Promise((r) => setTimeout(r, 300));
  return { win, errors, spec };
}

describe("decision template, share mode (inline spec)", () => {
  it("renders the escaped topic instead of staying on Loading", async () => {
    const { win, errors } = await renderShareMode();
    const lede = win.document.getElementById("lede");
    expect(errors).toEqual([]);
    // Escaped: the topic reads back as the literal characters, and its <b> is text,
    // not an element injected into the lede.
    expect(lede?.textContent).toContain(TOPIC);
    expect(lede?.querySelector("b")).toBeNull();
    expect(lede?.textContent).not.toMatch(/Loading/);
    win.close();
  });

  it("draws the option cards, not just the header", async () => {
    const { win, spec } = await renderShareMode();
    const text = win.document.body.textContent ?? "";
    for (const opt of spec.options) expect(text).toContain(opt.name);
    expect(win.document.querySelector(".spotlight")).not.toBeNull();
    win.close();
  });
});
