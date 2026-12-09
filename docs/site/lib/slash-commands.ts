import { SKILLS } from "@/lib/generated/skills-data";

// The user-invocable skills, one list for the /docs/commands page and its
// Markdown twin, so the two cannot differ (by construction, one list).
export const SLASH_COMMANDS = Object.values(SKILLS)
	.filter((skill) => skill.userInvocable)
	.sort((a, b) => a.name.localeCompare(b.name));
