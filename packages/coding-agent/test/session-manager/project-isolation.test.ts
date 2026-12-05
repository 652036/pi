import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../../src/config.ts";
import { SessionManager } from "../../src/core/session-manager.ts";

describe("SessionManager project isolation", () => {
	let tempDir: string;
	let projectA: string;
	let projectB: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "pi-session-isolation-"));
		vi.stubEnv(ENV_AGENT_DIR, join(tempDir, "agent"));
		projectA = join(tempDir, "client-app");
		projectB = join(tempDir, "client", "app");
		mkdirSync(projectA, { recursive: true });
		mkdirSync(projectB, { recursive: true });
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(tempDir, { recursive: true, force: true });
	});

	it.each(["default", "explicit-default", "custom"] as const)(
		"keeps discovery and continued writes in the current project with %s storage",
		async (storage) => {
			const defaultDir = SessionManager.create(projectA).getSessionDir();
			expect(SessionManager.create(projectB).getSessionDir()).toBe(defaultDir);
			const sessionDir =
				storage === "default" ? undefined : storage === "explicit-default" ? defaultDir : join(tempDir, "shared");
			const sessionA = SessionManager.create(projectA, sessionDir, { id: "session-a" });
			sessionA.appendMessage({ role: "user", content: "project A", timestamp: 1 });
			const sessionB = SessionManager.create(projectB, sessionDir, { id: "session-b" });
			sessionB.appendMessage({ role: "user", content: "project B", timestamp: 2 });
			const fileA = sessionA.getSessionFile()!;
			const fileB = sessionB.getSessionFile()!;
			utimesSync(fileA, new Date(1000), new Date(1000));
			utimesSync(fileB, new Date(2000), new Date(2000));
			const originalB = readFileSync(fileB, "utf8");

			const published: string[] = [];
			const listed = await SessionManager.list(projectA, sessionDir, (_loaded, _total, partial) => {
				published.push(...(partial?.map((session) => session.path) ?? []));
			});
			expect(listed.map((session) => session.path)).toEqual([fileA]);
			expect(published).not.toContain(fileB);
			expect(SessionManager.findById(projectA, "session-a", sessionDir)).toBe(fileA);
			expect(SessionManager.findById(projectA, "session-b", sessionDir)).toBeUndefined();
			expect(SessionManager.findById(projectB, "session-b", sessionDir)).toBe(fileB);
			expect((await SessionManager.listAll(sessionDir)).map((session) => session.path).sort()).toEqual(
				[fileA, fileB].sort(),
			);

			const continued = SessionManager.continueRecent(projectA, sessionDir);
			expect(continued.getSessionFile()).toBe(fileA);
			expect(continued.getCwd()).toBe(projectA);
			expect(continued.getHeader()!.cwd).toBe(projectA);
			expect(continued.buildSessionContext().messages).toEqual([
				{ role: "user", content: "project A", timestamp: 1 },
			]);
			continued.appendMessage({ role: "user", content: "follow-up for A", timestamp: 3 });
			expect(readFileSync(fileA, "utf8")).toContain("follow-up for A");
			expect(readFileSync(fileB, "utf8")).toBe(originalB);
		},
	);

	it("starts a new session when a colliding project has the only saved conversation", () => {
		const foreign = SessionManager.create(projectB);
		foreign.appendMessage({ role: "user", content: "project B only", timestamp: 1 });

		const continued = SessionManager.continueRecent(projectA);
		expect(continued.getSessionFile()).not.toBe(foreign.getSessionFile());
		expect(continued.getHeader()!.cwd).toBe(projectA);
		expect(continued.buildSessionContext().messages).toEqual([]);
	});
});
