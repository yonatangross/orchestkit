import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

// Capture the callback handed to useReportWebVitals so tests can drive metrics.
let capturedHandler: ((metric: unknown) => void) | null = null;
vi.mock("next/web-vitals", () => ({
	useReportWebVitals: (fn: (metric: unknown) => void) => {
		capturedHandler = fn;
	},
}));

// Imported after the mock so the component picks up the mocked hook.
import { WebVitalsReporter } from "@/components/web-vitals-reporter";

function setNodeEnv(value: string) {
	vi.stubEnv("NODE_ENV", value);
}

function emit(metric: Record<string, unknown>) {
	if (!capturedHandler) throw new Error("handler not registered");
	capturedHandler(metric);
}

const LCP = {
	name: "LCP",
	value: 1234.567,
	rating: "good",
	id: "v3-lcp-1",
	navigationType: "navigate",
};

const ANONYMOUS_STATES = [
	["no choice yet", { choice: null, signal: null }],
	["Decline", { choice: "declined", signal: null }],
	["Allow with Do Not Track", { choice: "accepted", signal: "dnt" }],
	["Allow with Global Privacy Control", { choice: "accepted", signal: "gpc" }],
] as const;

function applyState(state: { choice: "accepted" | "declined" | null; signal: "dnt" | "gpc" | null }) {
	if (state.choice) localStorage.setItem("cookie-consent", state.choice);
	else localStorage.removeItem("cookie-consent");
	Object.defineProperty(navigator, "doNotTrack", { value: state.signal === "dnt" ? "1" : undefined, configurable: true });
	Object.defineProperty(navigator, "globalPrivacyControl", { value: state.signal === "gpc" ? true : undefined, configurable: true });
}
function clearState() {
	localStorage.removeItem("cookie-consent");
	Object.defineProperty(navigator, "doNotTrack", { value: undefined, configurable: true });
	Object.defineProperty(navigator, "globalPrivacyControl", { value: undefined, configurable: true });
}

describe("WebVitalsReporter", () => {
	let sendBeacon: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		capturedHandler = null;
		setNodeEnv("production");
		window.sessionStorage.clear();
		// After an Allow the sampling decision is kept in sessionStorage; the
		// tests below that read it run in that state. The no-consent case has its
		// own test, which clears this.
		window.localStorage.setItem("cookie-consent", "accepted");
		// Deterministic "sampled in" by default.
		vi.spyOn(Math, "random").mockReturnValue(0);
		sendBeacon = vi.fn().mockReturnValue(true);
		Object.defineProperty(navigator, "sendBeacon", {
			value: sendBeacon,
			configurable: true,
			writable: true,
		});
		Object.defineProperty(window, "location", {
			value: { ...window.location, pathname: "/dashboard" },
			configurable: true,
			writable: true,
		});
	});

	afterEach(() => {
		window.localStorage.clear();
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	function fireVisibilityHidden() {
		Object.defineProperty(document, "visibilityState", {
			value: "hidden",
			configurable: true,
		});
		document.dispatchEvent(new Event("visibilitychange"));
	}

	it("buffers a metric and flushes via sendBeacon with the correct body shape on visibilitychange hidden", () => {
		render(<WebVitalsReporter />);
		emit(LCP);
		expect(sendBeacon).not.toHaveBeenCalled();

		fireVisibilityHidden();

		expect(sendBeacon).toHaveBeenCalledTimes(1);
		const [endpoint, blob] = sendBeacon.mock.calls[0] as [string, Blob];
		expect(endpoint).toBe("/api/analytics?consent=1");
		expect(blob).toBeInstanceOf(Blob);
		expect(blob.type).toBe("application/json");
		return blob.text().then((text: string) => {
			const body = JSON.parse(text);
			expect(body).toEqual({
				project_id: "orchestkit",
				events: [
					{
						name: "web-vital:LCP",
						path: "/dashboard",
						referrer: "",
						properties: {
							value: 1234.57, // rounded to 2 decimals
							rating: "good",
							id: "v3-lcp-1",
							navigationType: "navigate",
						},
					},
				],
			});
		});
	});

	it("prefixes event names with web-vital: and rounds value to 2 decimals", () => {
		render(<WebVitalsReporter />);
		emit({ name: "CLS", value: 0.123456, rating: "needs-improvement" });
		fireVisibilityHidden();

		const [, blob] = sendBeacon.mock.calls[0] as [string, Blob];
		return blob.text().then((text: string) => {
			const body = JSON.parse(text);
			expect(body.events[0].name).toBe("web-vital:CLS");
			expect(body.events[0].properties.value).toBe(0.12);
			expect(body.events[0].properties.id).toBeNull();
			expect(body.events[0].properties.navigationType).toBeNull();
		});
	});

	it("respects the sessionStorage sampling gate — not sampled = no flush", () => {
		// Pre-seed the session as "not sampled".
		window.sessionStorage.setItem("hq-cwv-sampled", "0");
		render(<WebVitalsReporter />);
		emit(LCP);
		fireVisibilityHidden();
		expect(sendBeacon).not.toHaveBeenCalled();
	});

	it("reuses the cached sampling decision deterministically", () => {
		// First mount decides + persists; Math.random()=0 < 0.1 => sampled.
		render(<WebVitalsReporter />);
		expect(window.sessionStorage.getItem("hq-cwv-sampled")).toBe("1");

		// Force a would-be "not sampled" roll; cached decision must win.
		vi.spyOn(Math, "random").mockReturnValue(0.99);
		render(<WebVitalsReporter />);
		emit(LCP);
		fireVisibilityHidden();
		expect(sendBeacon).toHaveBeenCalled();
	});

	it("is a no-op in development (never samples, never flushes)", () => {
		setNodeEnv("development");
		render(<WebVitalsReporter />);
		emit(LCP);
		fireVisibilityHidden();
		expect(sendBeacon).not.toHaveBeenCalled();
		// Should not even write a sampling decision in dev.
		expect(window.sessionStorage.getItem("hq-cwv-sampled")).toBeNull();
	});

	it("writes nothing to sessionStorage before the visitor allows analytics, and still samples", () => {
		// The privacy notice promises no browser storage before consent.
		window.localStorage.removeItem("cookie-consent");
		// Anonymous: the flush is a keepalive fetch (no Referer), not sendBeacon.
		const fetched = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
		vi.stubGlobal("fetch", fetched);
		render(<WebVitalsReporter />);
		expect(window.sessionStorage.getItem("hq-cwv-sampled")).toBeNull();
		expect(window.sessionStorage.length).toBe(0);

		emit(LCP);
		fireVisibilityHidden();
		expect(fetched).toHaveBeenCalledTimes(1);
		expect(sendBeacon).not.toHaveBeenCalled();
		expect(window.sessionStorage.length).toBe(0);
	});

	// An anonymous flush must not carry the page's Referer: sendBeacon takes no policy option, so it is fetch
	// keepalive with referrerPolicy no-referrer, in each of the four anonymous states. Allow (above) keeps sendBeacon.
	it.each(ANONYMOUS_STATES)("%s: flushes with a keepalive fetch and no Referer, never sendBeacon", (_name, state) => {
		applyState(state);
		window.sessionStorage.clear();
		const fetched = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
		vi.stubGlobal("fetch", fetched);
		try {
			render(<WebVitalsReporter />);
			emit(LCP);
			fireVisibilityHidden();
			expect(sendBeacon).not.toHaveBeenCalled();
			expect(fetched).toHaveBeenCalledTimes(1);
			const init = (fetched.mock.calls[0] as unknown as [string, RequestInit])[1];
			expect(init.keepalive).toBe(true);
			expect(init.referrerPolicy).toBe("no-referrer");
			expect(fetched.mock.calls[0][0]).toBe("/api/analytics");
		} finally {
			clearState();
		}
	});

	it("ignores untracked metric names", () => {
		render(<WebVitalsReporter />);
		emit({ name: "Next.js-hydration", value: 42 });
		fireVisibilityHidden();
		expect(sendBeacon).not.toHaveBeenCalled();
	});

	it("flushes on pagehide and falls back to keepalive fetch when sendBeacon is absent", () => {
		Object.defineProperty(navigator, "sendBeacon", {
			value: undefined,
			configurable: true,
			writable: true,
		});
		const fetchMock = vi.fn().mockResolvedValue(undefined);
		vi.stubGlobal("fetch", fetchMock);

		render(<WebVitalsReporter />);
		emit(LCP);
		window.dispatchEvent(new Event("pagehide"));

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [endpoint, init] = fetchMock.mock.calls[0] as [
			string,
			RequestInit & { keepalive?: boolean },
		];
		expect(endpoint).toBe("/api/analytics?consent=1");
		expect(init.method).toBe("POST");
		expect(init.keepalive).toBe(true);
	});

	describe("10% per-session sampling gate", () => {
		it("samples in when Math.random() rolls just below the 0.1 threshold", () => {
			vi.spyOn(Math, "random").mockReturnValue(0.099999);
			render(<WebVitalsReporter />);
			expect(window.sessionStorage.getItem("hq-cwv-sampled")).toBe("1");

			emit(LCP);
			fireVisibilityHidden();
			expect(sendBeacon).toHaveBeenCalledTimes(1);
		});

		it("samples out when Math.random() rolls exactly at the 0.1 threshold", () => {
			vi.spyOn(Math, "random").mockReturnValue(0.1);
			render(<WebVitalsReporter />);
			expect(window.sessionStorage.getItem("hq-cwv-sampled")).toBe("0");

			emit(LCP);
			fireVisibilityHidden();
			expect(sendBeacon).not.toHaveBeenCalled();
		});

		it("samples out when Math.random() rolls above the 0.1 threshold", () => {
			vi.spyOn(Math, "random").mockReturnValue(0.5);
			render(<WebVitalsReporter />);
			expect(window.sessionStorage.getItem("hq-cwv-sampled")).toBe("0");

			emit(LCP);
			fireVisibilityHidden();
			expect(sendBeacon).not.toHaveBeenCalled();
		});
	});

	it("never writes a sampling decision or sends when sessionStorage access throws", () => {
		// isSampled() must fail open (return false) if sessionStorage is unavailable —
		// simulate a browser that throws on storage access (private mode / quota).
		//
		// Replace the whole `sessionStorage` accessor. Neither
		// vi.spyOn(window.sessionStorage, "getItem") nor
		// vi.spyOn(Storage.prototype, "getItem") intercepts under this jsdom —
		// both were verified to leave the call untouched (hasOwnProperty was
		// false and the throw never fired). That is how this test went vacuous:
		// getItem simply returned null, the beforeEach Math.random() stub of 0 put
		// the session inside the 10% sample, a beacon went out, and the assertion
		// below failed for a reason that had nothing to do with storage throwing.
		// The fail-open branch it names had never actually been exercised.
		const original = Object.getOwnPropertyDescriptor(
			window,
			"sessionStorage",
		) as PropertyDescriptor;
		const throwing = () => {
			throw new Error("SecurityError: storage disabled");
		};
		Object.defineProperty(window, "sessionStorage", {
			configurable: true,
			get: () =>
				({
					getItem: throwing,
					setItem: throwing,
					removeItem: throwing,
					clear: () => {},
					key: () => null,
					length: 0,
				}) as unknown as Storage,
		});

		// Guard the guard: if a future jsdom change breaks interception again,
		// fail here with a clear cause instead of silently going vacuous.
		expect(() => window.sessionStorage.getItem("hq-cwv-sampled")).toThrow(
			"storage disabled",
		);

		try {
			render(<WebVitalsReporter />);
			emit(LCP);
			fireVisibilityHidden();
			expect(sendBeacon).not.toHaveBeenCalled();
		} finally {
			Object.defineProperty(window, "sessionStorage", original);
		}
	});

	it("emits a payload shaped with project_id 'orchestkit' and an event name <= 50 chars", () => {
		render(<WebVitalsReporter />);
		emit(LCP);
		fireVisibilityHidden();

		const [, blob] = sendBeacon.mock.calls[0] as [string, Blob];
		return blob.text().then((text: string) => {
			const body = JSON.parse(text);
			expect(body.project_id).toBe("orchestkit");
			expect(body.events[0].name.length).toBeLessThanOrEqual(50);
		});
	});
});
