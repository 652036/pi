import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager } from "../../src/core/session-manager.ts";

// Regression for https://github.com/earendil-works/pi/issues/9950.
describe("SessionManager legacy forks", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "pi-legacy-fork-"));
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	function writeSource(version: number | undefined, entries: unknown[]): { path: string; content: string } {
		const path = join(tempDir, "source.jsonl");
		const header = {
			type: "session",
			version,
			id: "legacy-source",
			timestamp: "2025-01-01T00:00:00Z",
			cwd: join(tempDir, "source-project"),
		};
		const content = `${[header, ...entries].map((entry) => JSON.stringify(entry)).join("\n")}\n`;
		writeFileSync(path, content);
		return { path, content };
	}

	it.each([undefined, 1])("preserves the full tree when forking a v1 session with version %s", (version) => {
		const messages = ["first", "second", "third"].map((content, timestamp) => ({
			role: "user" as const,
			content,
			timestamp,
		}));
		const source = writeSource(
			version,
			messages.map((message) => ({ type: "message", timestamp: "2025-01-01T00:00:01Z", message })),
		);
		const target = join(tempDir, "target-project");
		const fork = SessionManager.forkFrom(source.path, target, join(tempDir, "sessions"));

		expect(fork.getHeader()).toMatchObject({ version: 3, cwd: target, parentSession: source.path });
		expect(fork.getEntryCount()).toBe(3);
		expect(fork.getBranch()).toHaveLength(3);
		expect(fork.buildSessionContext().messages).toEqual(messages);
		const followUp = { role: "user" as const, content: "follow-up", timestamp: 4 };
		fork.appendMessage(followUp);
		expect(fork.buildSessionContext().messages).toEqual([...messages, followUp]);
		const reopened = SessionManager.open(fork.getSessionFile()!, join(tempDir, "sessions"));
		expect(reopened.buildSessionContext().messages).toEqual([...messages, followUp]);
		expect(reopened.getBranch()).toHaveLength(4);
		expect(readFileSync(source.path, "utf8")).toBe(source.content);
	});

	it("migrates a v1 compaction's retained entry before writing the new header", () => {
		const source = writeSource(undefined, [
			{
				type: "message",
				timestamp: "2025-01-01T00:00:01Z",
				message: { role: "user", content: "old", timestamp: 1 },
			},
			{
				type: "message",
				timestamp: "2025-01-01T00:00:02Z",
				message: { role: "user", content: "kept", timestamp: 2 },
			},
			{
				type: "compaction",
				timestamp: "2025-01-01T00:00:03Z",
				summary: "summary of old",
				firstKeptEntryIndex: 2,
				tokensBefore: 100,
			},
		]);
		const fork = SessionManager.forkFrom(source.path, tempDir, join(tempDir, "sessions"));
		const expectedMessages = [
			{
				role: "compactionSummary",
				summary: "summary of old",
				tokensBefore: 100,
				timestamp: Date.parse("2025-01-01T00:00:03Z"),
			},
			{ role: "user", content: "kept", timestamp: 2 },
		];
		expect(fork.buildSessionContext().messages).toEqual(expectedMessages);
		expect(SessionManager.open(fork.getSessionFile()!).buildSessionContext().messages).toEqual(expectedMessages);
		expect(readFileSync(source.path, "utf8")).toBe(source.content);
	});

	it("migrates v2 hook messages without changing entry IDs or the source file", () => {
		const source = writeSource(2, [
			{
				type: "message",
				id: "legacy-hook",
				parentId: null,
				timestamp: "2025-01-01T00:00:01Z",
				message: {
					role: "hookMessage",
					customType: "legacy",
					content: "hook content",
					display: false,
					timestamp: 1,
				},
			},
		]);
		const fork = SessionManager.forkFrom(source.path, tempDir, join(tempDir, "sessions"));
		expect(fork.getLeafId()).toBe("legacy-hook");
		expect(fork.buildSessionContext().messages).toEqual([
			{ role: "custom", customType: "legacy", content: "hook content", display: false, timestamp: 1 },
		]);
		expect(SessionManager.open(fork.getSessionFile()!).buildSessionContext()).toEqual(fork.buildSessionContext());
		expect(readFileSync(source.path, "utf8")).toBe(source.content);
	});
});
