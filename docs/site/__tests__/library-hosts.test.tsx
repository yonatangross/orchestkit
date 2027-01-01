import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { LibraryCatalog } from "@/components/library-catalog";
import { LIBRARY_HOSTS, LIBRARY_ITEMS } from "@/lib/generated/library-data";
import { HOST_LINES, hostLine, onHosts } from "@/lib/library-hosts-view";
import { HOST_INSTALLS } from "@/lib/host-installs";

describe("per-host line (generated from the manifests)", () => {
  it("has no line for Claude Code, and one for each other host", () => {
    expect(hostLine("claude")).toBeNull();
    expect(HOST_LINES.map((l) => l.id)).toEqual(
      HOST_INSTALLS.map((h) => h.id).filter((id) => id !== "claude"),
    );
  });

  it("Cursor: all 7 skills and 4 agents of the run ship", () => {
    expect(hostLine("cursor")).toBe(
      "On Cursor: all 7 skills and 4 agents of this run ship.",
    );
  });

  it("Codex: 4 of 7 skills with their $ork- names, and 4 roles", () => {
    const line = hostLine("codex") ?? "";
    expect(line).toContain("4 of this run's 7 skills ship ($ork-implement, $ork-brainstorm, $ork-verify, $ork-commit)");
    expect(line).toContain("agents run as 4 roles");
    expect(line).not.toContain("Claude Code only");
  });

  it("Devin ships the run's skills and agents", () => {
    expect(LIBRARY_HOSTS.devin.skills).not.toBeNull();
    const line = hostLine("devin") ?? "";
    expect(line).toContain("all 7 skills and 4 agents of this run ship");
  });

  it("the starter hosts and Pi each get a generated line", () => {
    for (const id of ["opencode", "muse", "pi", "agy"] as const) {
      expect(hostLine(id), id).toMatch(/^On .+: /);
    }
  });
});

describe("on: marks", () => {
  const find = (kind: string, name: string) =>
    LIBRARY_ITEMS.find((i) => i.kind === kind && i.name === name);

  it("the library holds skills and agents only", () => {
    expect(new Set(LIBRARY_ITEMS.map((i) => i.kind))).toEqual(new Set(["skill", "agent"]));
  });

  it("implement ships on every ork-capable host, never on OpenCode", () => {
    const item = find("skill", "implement");
    const hosts = item ? onHosts(item) : [];
    expect(hosts).toEqual([
      "Claude Code",
      "Cursor",
      "Codex",
      "Devin",
      "Muse Code",
      "Pi",
      "Antigravity",
    ]);
  });

  it("every list row carries its mark in the server HTML", () => {
    const doc = new DOMParser().parseFromString(
      renderToStaticMarkup(<LibraryCatalog />),
      "text/html",
    );
    expect(doc.querySelectorAll("#library-list .lib-on")).toHaveLength(LIBRARY_ITEMS.length);
    expect(doc.querySelectorAll("[data-host-line]")).toHaveLength(7);
  });
});
