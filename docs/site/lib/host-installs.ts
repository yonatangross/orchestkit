import type { HostId } from "@/components/host-marks";
import { SITE } from "@/lib/constants";
import type { LibraryTab } from "@/lib/library-tab";

/** Starter 8. Never the bare `npx skills add yonatangross/orchestkit` firehose.
 *  Mix: top measured skills.sh installs + ork skills we retain (see README Install). */
export const SKILLS_SH_STARTER =
	"npx skills add yonatangross/orchestkit -s devops-deployment -s verify -s brainstorm -s expect -s auto -s review-pr -s fix-issue -s commit";

export type HostInstallSpec = {
	id: HostId;
	name: string;
	href: string;
	what: string;
	where: string;
	commands: string[];
	/**
	 * Clipboard payload when it should differ from the displayed lines. Claude
	 * Code is one command now, so display and copy match.
	 */
	copy?: string;
	/** Show a `$` prefix. Off for repository URLs and slash commands. */
	prompt: boolean;
	then?: { label: string; commands: string[]; prompt: boolean };
};

/**
 * THE host order, by demand (PostHog host picks, 2026-09-25). The home chips,
 * the Installation grid and the setup wizard all render in this order, so a
 * host added or moved here moves everywhere at once.
 */
export const HOST_INSTALLS: readonly HostInstallSpec[] = [
	{
		id: "claude",
		name: "Claude Code",
		href: "/docs/getting-started/claude-code",
		what: "Full ork plugin: skills and agents. Hooks: ork-guards.",
		where: "Paste in a terminal.",
		commands: [SITE.installCommand],
		copy: SITE.installCommand,
		prompt: true,
		then: { label: "Then run", commands: ["/ork:setup"], prompt: false },
	},
	{
		id: "cursor",
		name: "Cursor",
		href: "/docs/getting-started/cursor",
		what: "Same ork plugin. Claude hook scripts are not registered.",
		where: "Customize → Plugins → Browse Marketplace → Add Marketplace → Import from GitHub. Paste the repo URL, choose User scope and import. Install ork and open a new chat.",
		commands: ["https://github.com/yonatangross/orchestkit"],
		prompt: false,
		then: {
			label: "Then in a new chat",
			commands: ["/ork:setup"],
			prompt: false,
		},
	},
	{
		id: "codex",
		name: "Codex",
		href: "/docs/getting-started/codex",
		what: "Portable ork-codex pack. Not the Claude Code plugin.",
		where: "Paste in a terminal, then restart Codex.",
		commands: [
			"codex plugin marketplace add yonatangross/orchestkit --ref main --sparse .agents/plugins --sparse plugins/ork-codex",
			"codex plugin add ork-codex@orchestkit-codex",
		],
		prompt: true,
		then: { label: "Then invoke", commands: ["$ork-implement"], prompt: false },
	},
	{
		id: "devin",
		name: "Devin",
		href: "/docs/getting-started/devin",
		what: "The ork plugin from git. Hooks do not load.",
		where:
			"Paste in a terminal with the Devin CLI signed in. The #plugins/ork fragment installs the plugin tree directly; a bare install also resolves it via .devin-plugin.",
		commands: [
			"devin plugins install https://github.com/yonatangross/orchestkit#plugins/ork",
		],
		prompt: true,
		then: {
			label: "Then verify",
			commands: ["devin plugins info ork"],
			prompt: true,
		},
	},
	{
		id: "opencode",
		name: "OpenCode",
		href: "/docs/getting-started/skills-sh#opencode",
		what: "Agent Skills via skills.sh. No separate marketplace plugin.",
		where: "Paste in the repo.",
		commands: [SKILLS_SH_STARTER],
		prompt: true,
	},
	{
		id: "muse",
		name: "Muse Code",
		href: "/docs/getting-started/muse",
		what: "Skills via .agents/skills. No ork-muse pack.",
		where: "Paste in the repo. Muse Code already scans .agents/skills.",
		commands: [SKILLS_SH_STARTER],
		prompt: true,
		then: {
			label: "Then confirm",
			commands: ["muse skills list"],
			prompt: true,
		},
	},
	{
		id: "pi",
		name: "Pi",
		href: "/docs/guides/orchestkit-on-pi-codex-cursor",
		what: "Shipped pi manifest. No ork-pi pack.",
		where: "Paste in a terminal. Add -l to pin the project.",
		commands: ["pi install git:github.com/yonatangross/orchestkit"],
		prompt: true,
	},
	{
		id: "agy",
		name: "Antigravity",
		href: "/docs/getting-started/agy",
		what: "Agent Skills via .agents/skills. No hooks, no MCP config.",
		where: "Paste in the repo. agy reads the workspace .agents/skills.",
		commands: [SKILLS_SH_STARTER],
		prompt: true,
		then: {
			label: "Then verify",
			commands: ['agy -p "/skills" --add-dir "$PWD"'],
			prompt: true,
		},
	},
];

export const HOST_INSTALL_BY_ID: Record<HostId, HostInstallSpec> = Object.fromEntries(
	HOST_INSTALLS.map((spec) => [spec.id, spec]),
) as Record<HostId, HostInstallSpec>;

/** Host ids in HOST_INSTALLS order. */
export const HOST_IDS: readonly HostId[] = HOST_INSTALLS.map((spec) => spec.id);

export function parseHostId(
	value: string | string[] | undefined,
): HostId {
	const raw = Array.isArray(value) ? value[0] : value;
	const id = raw?.trim().toLowerCase();
	return HOST_IDS.includes(id as HostId) ? (id as HostId) : "claude";
}

/** Homepage picker URL. Claude is the default, so it stays `/` when the catalog is on skills. */
export function homeInstallHref(host: HostId, lib: LibraryTab = "skills"): string {
	const params = new URLSearchParams();
	if (host !== "claude") params.set("host", host);
	if (lib !== "skills") params.set("lib", lib);
	const query = params.toString();
	return query ? `/?${query}` : "/";
}

export const SKILLS_SH_HOST_IDS = ["muse", "opencode", "agy"] as const;

export type StackHint = "backend" | "frontend" | "fullstack" | "python";

export const STACK_HINTS: readonly {
	id: StackHint;
	label: string;
	description: string;
	extras: readonly string[];
	setupBias: string;
}[] = [
	{
		id: "backend",
		label: "Backend",
		description: "APIs, databases, microservices",
		extras: ["api-design", "database-patterns"],
		setupBias: "API and database skills",
	},
	{
		id: "frontend",
		label: "Frontend",
		description: "React, UI, design systems",
		extras: ["performance", "component-search", "design-to-code"],
		setupBias: "React and UI skills",
	},
	{
		id: "fullstack",
		label: "Full-Stack",
		description: "Both backend and frontend",
		extras: ["api-design", "performance"],
		setupBias: "API plus React skills",
	},
	{
		id: "python",
		label: "Python",
		description: "FastAPI, SQLAlchemy, data science",
		extras: ["python-backend"],
		setupBias: "python-backend / FastAPI skills",
	},
];

export function isSkillsShHost(id: HostId): boolean {
	return (SKILLS_SH_HOST_IDS as readonly string[]).includes(id);
}

export function withSkillsShExtras(base: string, extras: readonly string[]): string {
	let cmd = base;
	for (const skill of extras) {
		const flag = `-s ${skill}`;
		if (cmd.includes(flag)) continue;
		cmd += ` ${flag}`;
	}
	return cmd;
}

/** Install lines for a host. Stack only mutates skills.sh; never a second plugin. */
export function installCommandsForHost(
	host: HostId,
	stack: StackHint | null,
): string[] {
	const spec = HOST_INSTALL_BY_ID[host];
	if (!isSkillsShHost(host) || !stack) return [...spec.commands];
	const extras = STACK_HINTS.find((s) => s.id === stack)?.extras ?? [];
	return spec.commands.map((line) =>
		line.startsWith("npx skills add") ? withSkillsShExtras(line, extras) : line,
	);
}

export function stackHintCopy(host: HostId, stack: StackHint | null): string | null {
	if (!stack) return null;
	const hint = STACK_HINTS.find((s) => s.id === stack);
	if (!hint) return null;
	if (host === "claude" || host === "cursor") {
		return `After install, /ork:setup will bias toward ${hint.setupBias}. The plugin is still ork.`;
	}
	if (host === "codex") {
		return `ork-codex stays the same pack. ${hint.setupBias} live in the full Claude plugin, not this pack.`;
	}
	if (host === "devin") {
		return "Same git install for every stack. Devin takes no -s flags.";
	}
	return `Starter 8 plus ${hint.extras.map((s) => `-s ${s}`).join(" ")}. Still skills.sh. No native pack.`;
}

/**
 * Plain-Markdown rendering of <HostInstallGrid />. Served in place of the MDX
 * tag when a docs page goes out as Markdown (MCP orchestkit_docs_get, /api/md,
 * llms-full.txt): without it an agent receives a literal component tag instead
 * of the install commands.
 */
export function hostInstallGridMarkdown(): string {
	return HOST_INSTALLS.map(specMarkdown).join("\n\n");
}

/** One `<HostInstall host="..." />` card as Markdown; null for an unknown id. */
export function hostInstallMarkdown(id: string): string | null {
	const spec = HOST_INSTALLS.find((item) => item.id === id);
	return spec ? specMarkdown(spec) : null;
}

function specMarkdown(spec: HostInstallSpec): string {
	// The fenced block is the copyable text: render the same clipboard
	// payload InstallSnippet produces (no visual `$` prompt; terminal
	// commands chain with && so a failed first step stops the second).
	const block = (commands: string[], prompt: boolean, copy?: string) =>
		["```", copy ?? commands.join(prompt ? " && " : "\n"), "```"].join("\n");
	return [
		`### ${spec.name}`,
		"",
		`${spec.what} ${spec.where}`,
		"",
		block(spec.commands, spec.prompt, spec.copy),
		...(spec.then
			? ["", `${spec.then.label}:`, "", block(spec.then.commands, spec.then.prompt)]
			: []),
		"",
		`Docs: ${SITE.domain}${spec.href}`,
	].join("\n");
}
