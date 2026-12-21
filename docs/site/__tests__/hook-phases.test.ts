import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HOOK_EVENT_PAGES, isHookEventPage } from "@/lib/hook-events";
import { groupedHookEvents, HOOK_PHASES } from "@/lib/hook-phases";

/** Events that have a registered handler in src/hooks/hooks.json. */
function registeredEvents(): string[] {
  const registry = JSON.parse(
    readFileSync(join(__dirname, "../../../src/hooks/hooks.json"), "utf8"),
  ) as { hooks: Record<string, unknown[]> };
  return Object.keys(registry.hooks);
}

function kebab(event: string): string {
  return event.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
}

describe("hook phases", () => {
  it("has one event page per registered hook event (non-empty floor)", () => {
    const events = registeredEvents().map(kebab).sort();
    expect(events).toEqual([
      "elicitation",
      "post-tool-use",
      "pre-compact",
      "pre-skill-shell-command",
      "pre-tool-use",
      "session-end",
      "session-start",
      "stop",
    ]);
    expect(HOOK_EVENT_PAGES.map((e) => e.slug).sort()).toEqual(events);
  });

  it("covers every hook event page exactly once", () => {
    const grouped = groupedHookEvents();
    const slugs = grouped.flatMap((phase) => phase.events.map((e) => e.slug));
    expect(slugs.length).toBeGreaterThan(0);
    expect(slugs).toHaveLength(HOOK_EVENT_PAGES.length);
    expect(new Set(slugs).size).toBe(HOOK_EVENT_PAGES.length);
    expect(slugs.sort()).toEqual(
      HOOK_EVENT_PAGES.map((e) => e.slug).sort(),
    );
  });

  it("declares each event page in exactly one phase, with no phase naming a page that is gone", () => {
    const declared = HOOK_PHASES.flatMap((phase) => [...phase.slugs]);
    expect(declared.length).toBeGreaterThan(0);
    expect(declared.sort()).toEqual(HOOK_EVENT_PAGES.map((e) => e.slug).sort());
    expect(HOOK_PHASES).toHaveLength(2);
  });
});

describe("isHookEventPage", () => {
  it("matches a three-segment event page for a surviving event, not the index, a spotlight or a skill", () => {
    expect(isHookEventPage(["reference", "hooks", "pre-tool-use"])).toBe(true);
    expect(isHookEventPage(["reference", "hooks", "post-tool-use"])).toBe(true);
    expect(isHookEventPage(["reference", "hooks", "elicitation"])).toBe(true);
    expect(isHookEventPage(["reference", "hooks", "session-end"])).toBe(true);
    expect(isHookEventPage(["reference", "hooks", "user-prompt-submit"])).toBe(false);
    expect(isHookEventPage(["reference", "hooks"])).toBe(false);
    expect(isHookEventPage(["reference", "hooks", "spotlights"])).toBe(false);
    expect(isHookEventPage(["reference", "skills", "tdd"])).toBe(false);
  });
});
