// oxlint-disable effecttsgo/node-builtin-import -- Tests write real temp OMP session JSONL files to exercise the watcher.

import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import type { AcpExternalNotice } from "@t3tools/provider-acp/server/adapter";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";

import {
  findOmpSessionFile,
  parseOmpSessionNoticeLine,
  resolveOmpSessionsDir,
  watchOmpSessionNotices,
} from "./sessionNotices.ts";

describe("parseOmpSessionNoticeLine", () => {
  it("parses structured notes from OMP custom_message advisor entries", () => {
    const line = JSON.stringify({
      type: "custom_message",
      customType: "advisor",
      display: true,
      id: "ec276235",
      timestamp: "2026-12-07T23:49:55.961Z",
      content:
        '<advisory severity="concern" guidance="weigh, don\'t blindly obey">\nCheck AppUpdater.swift:14.\n</advisory>',
      details: {
        notes: [
          {
            note: "Check AppUpdater.swift:14.",
            severity: "concern",
          },
        ],
      },
    });

    const notice = parseOmpSessionNoticeLine(line);
    expect(notice).not.toBeNull();
    expect(notice?.id).toBe("ec276235");
    expect(notice?.title).toBe("Advisor · Concern");
    expect(notice?.message).toBe("Check AppUpdater.swift:14.");
    expect(notice?.card).toEqual({
      kind: "advisory",
      notes: [{ note: "Check AppUpdater.swift:14.", severity: "concern" }],
    });
  });

  it("summarizes mixed-severity notes and keeps non-default advisor names", () => {
    const line = JSON.stringify({
      type: "custom_message",
      customType: "advisor",
      display: true,
      id: "abc12345",
      content: "",
      details: {
        notes: [
          { note: "Close the escape hatch.", severity: "blocker", advisor: "security" },
          { note: "Drop the dead import.", severity: "nit", advisor: "default" },
          { note: "Verify lock TTL.", severity: "concern", advisor: "reliability" },
        ],
      },
    });

    const notice = parseOmpSessionNoticeLine(line);
    expect(notice?.level).toBe("info");
    expect(notice?.title).toBe("Advisor · 1 blocker · 1 concern · 1 nit");
    expect(notice?.card).toEqual({
      kind: "advisory",
      notes: [
        { note: "Close the escape hatch.", severity: "blocker", advisor: "security" },
        { note: "Drop the dead import.", severity: "nit" },
        { note: "Verify lock TTL.", severity: "concern", advisor: "reliability" },
      ],
    });
  });

  it("falls back to parsing <advisory> content blocks when details.notes is absent", () => {
    const line = JSON.stringify({
      type: "custom_message",
      customType: "advisor",
      display: true,
      id: "fb1",
      content:
        '<advisory severity="blocker" guidance="weigh, don\'t blindly obey">\nFix the migration before pushing.\n</advisory>',
    });

    const notice = parseOmpSessionNoticeLine(line);
    expect(notice?.message).toBe("Fix the migration before pushing.");
    expect(notice?.card).toEqual({
      kind: "advisory",
      notes: [{ note: "Fix the migration before pushing.", severity: "blocker" }],
    });
  });

  it("ignores hidden or non-notice entries", () => {
    expect(
      parseOmpSessionNoticeLine(
        JSON.stringify({
          type: "custom_message",
          customType: "advisor",
          display: false,
          details: { notes: [{ note: "Hidden", severity: "note" }] },
        }),
      ),
    ).toBeNull();

    expect(
      parseOmpSessionNoticeLine(
        JSON.stringify({
          type: "message",
          message: { role: "assistant", content: [{ type: "text", text: "advisor mentioned" }] },
        }),
      ),
    ).toBeNull();

    for (const customType of [
      "unknown",
      "async-result",
      "async-notify",
      "irc:incoming",
      "irc:relay",
      "irc:workpool",
      "collab-prompt",
      "launch-completion",
      "lsp-late-diagnostic",
      "skill-prompt",
    ]) {
      expect(
        parseOmpSessionNoticeLine(
          JSON.stringify({
            type: "custom_message",
            customType,
            details: { unexpected: true },
          }),
        ),
      ).toBeNull();
    }
    expect(parseOmpSessionNoticeLine('{"type":"custom_message",')).toBeNull();
  });

  it("parses the supported OMP session custom-message formats", () => {
    const cases = [
      {
        customType: "async-result",
        details: {
          jobs: [
            {
              jobId: "build",
              type: "bash",
              status: "completed",
              label: "vp run build",
              durationMs: 280,
              intent: null,
              exitCode: 0,
            },
            {
              jobId: "review",
              type: "task",
              status: "failed",
              label: "Review",
              durationMs: 430,
              intent: "Review the patch",
              agentId: "reviewer",
              exitCode: null,
            },
          ],
        },
        card: {
          kind: "background_jobs",
          jobs: [
            {
              id: "build",
              jobType: "bash",
              status: "completed",
              label: "vp run build",
              durationMs: 280,
              exitCode: 0,
            },
            {
              id: "review",
              jobType: "task",
              status: "failed",
              label: "Review",
              durationMs: 430,
              intent: "Review the patch",
              agent: "reviewer",
            },
          ],
        },
        level: "warning",
      },
      {
        customType: "async-notify",
        details: {
          reports: [
            {
              id: "build",
              type: "bash",
              pattern: "error",
              lines: ["error: missing import"],
              omitted: 2,
              running: true,
              stopped: false,
            },
          ],
        },
        card: {
          kind: "job_output",
          reports: [
            {
              id: "build",
              jobType: "bash",
              pattern: "error",
              lines: ["error: missing import"],
              omitted: 2,
              state: "running",
            },
          ],
        },
        level: "info",
      },
      {
        customType: "irc:incoming",
        details: {
          id: "msg-1",
          from: "reviewer",
          message: "Ready to merge.",
          fromParent: false,
          broadcast: true,
        },
        card: {
          kind: "agent_message",
          channel: "direct",
          from: "reviewer",
          body: "Ready to merge.",
          broadcast: true,
        },
        level: "info",
      },
      {
        customType: "irc:relay",
        details: {
          from: "agent-12",
          fromLabel: "Reviewer",
          to: "author",
          body: "Check the migration.",
        },
        card: {
          kind: "agent_message",
          channel: "relay",
          from: "Reviewer",
          to: "author",
          body: "Check the migration.",
        },
        level: "info",
      },
      {
        customType: "irc:workpool",
        details: {
          pool: "frontend",
          from: "pool:frontend",
          to: "author",
          body: "Navigation is ready.",
          mode: "broadcast",
        },
        card: {
          kind: "agent_message",
          channel: "pool",
          from: "pool:frontend",
          to: "author",
          body: "Navigation is ready.",
        },
        level: "info",
      },
      {
        customType: "collab-prompt",
        details: { from: "guest" },
        content: [{ type: "text", text: "Please check the dialog." }],
        card: {
          kind: "agent_message",
          channel: "collab",
          from: "guest",
          body: "Please check the dialog.",
        },
        level: "info",
      },
      {
        customType: "launch-completion",
        details: {
          daemons: [{ name: "dev", id: "dev-1", state: "exited", exitCode: 1, restartCount: 2 }],
        },
        card: {
          kind: "process_exits",
          processes: [{ name: "dev", state: "exited", exitCode: 1, restartCount: 2 }],
        },
        level: "warning",
      },
      {
        customType: "launch-completion",
        details: {
          daemons: [
            {
              id: "3319d8cb",
              kind: "daemon",
              scope: "session",
              key: "OmpMlxIntegration",
              label: "vp run dev",
              state: "failed",
              pids: [],
              exitCode: 3,
              restartCount: 0,
              outputBytes: 807,
              supervised: true,
            },
          ],
        },
        card: {
          kind: "process_exits",
          processes: [{ name: "OmpMlxIntegration", state: "failed", exitCode: 3, restartCount: 0 }],
        },
        level: "warning",
      },
      {
        customType: "lsp-late-diagnostic",
        details: {
          files: [
            {
              path: "/app/Main.swift",
              summary: "1 error",
              errored: true,
              messages: ["/app/Main.swift:2:8 [error] [SourceKit] No such module 'DewCore'"],
            },
          ],
        },
        card: {
          kind: "late_diagnostics",
          files: [
            {
              path: "/app/Main.swift",
              summary: "1 error",
              errored: true,
              messages: ["/app/Main.swift:2:8 [error] [SourceKit] No such module 'DewCore'"],
            },
          ],
        },
        level: "warning",
      },
      {
        customType: "skill-prompt",
        details: { name: "typescript", path: "/skills/typescript/SKILL.md" },
        card: { kind: "skill_loaded", name: "typescript", path: "/skills/typescript/SKILL.md" },
        level: "info",
      },
    ];
    for (const { customType, details, card, level, ...entry } of cases) {
      const notice = parseOmpSessionNoticeLine(
        JSON.stringify({
          type: "custom_message",
          id: customType,
          display: true,
          customType,
          details,
          ...entry,
        }),
      );
      expect(notice?.card, customType).toEqual(card);
      expect(notice?.level, customType).toBe(level);
    }
  });

  it("cleans async-result output and caps the head without splitting lines or surrogate pairs", () => {
    const parseOutput = (content: string) =>
      parseOmpSessionNoticeLine(
        JSON.stringify({
          type: "custom_message",
          customType: "async-result",
          details: {
            jobs: [
              {
                jobId: "review",
                type: "task",
                status: "complete",
                label: "Review",
                durationMs: 200,
              },
            ],
          },
          content,
        }),
      )?.card;
    const wrap = (tag: "output" | "preview", output: string) =>
      `<system-notice>\nBackground job review has completed. Resume your work using the result below.\n<task-result id="review" agent="reviewer" status="completed" duration="200ms">\n<${tag}>\n${output}\n</${tag}>\n</task-result>\nreviewer is now idle — message it via write.\n</system-notice>`;
    expect(parseOutput(wrap("output", "No issues found."))).toMatchObject({
      kind: "background_jobs",
      output: "No issues found.",
    });
    const head = "First finding.\n" + "x".repeat(3950);
    expect(parseOutput(wrap("preview", `${head}\n${"tail".repeat(100)}`))).toMatchObject({
      output: head,
      outputTruncated: true,
    });
    expect(parseOutput(wrap("output", `${"x".repeat(3999)}😀tail`))).toMatchObject({
      output: "x".repeat(3999),
      outputTruncated: true,
    });
    expect(parseOutput(wrap("output", ""))).not.toHaveProperty("output");
    expect(
      parseOutput(
        "<system-notice>\nBackground job review has failed. Resume your work using the result below.\nCompilation failed.\nCommand exited with code 1\n</system-notice>",
      ),
    ).toMatchObject({
      output: "Compilation failed.\nCommand exited with code 1",
    });
  });
});

describe("resolveOmpSessionsDir", () => {
  it("follows PI_CODING_AGENT_DIR, PI_CONFIG_DIR, and default home layout", () => {
    expect(resolveOmpSessionsDir({ PI_CODING_AGENT_DIR: "/tmp/custom-agent" }, "/Users/test")).toBe(
      NodePath.join(NodePath.resolve("/tmp/custom-agent"), "sessions"),
    );
    expect(resolveOmpSessionsDir({ PI_CONFIG_DIR: "/tmp/omp-cfg" }, "/Users/test")).toBe(
      NodePath.join("/tmp/omp-cfg", "agent", "sessions"),
    );
    expect(resolveOmpSessionsDir({}, "/Users/test")).toBe(
      NodePath.join("/Users/test", ".omp", "agent", "sessions"),
    );
  });
});

describe("watchOmpSessionNotices", () => {
  it.live("tails newly appended advisor cards and dedupes across file rewrites", () =>
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "omp-advisor-new-"))),
        (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
      );
      const homeDir = NodePath.join(root, "home");
      const cwd = NodePath.join(homeDir, "code", "demo");
      const sessionsDir = NodePath.join(homeDir, ".omp", "agent", "sessions");
      const cwdDir = NodePath.join(sessionsDir, "-code-demo");
      yield* Effect.promise(() => NodeFSP.mkdir(cwdDir, { recursive: true }));
      const sessionId = "01a252e6-ef65-76b9-bd58-730ee1458148";
      const sessionFile = NodePath.join(cwdDir, `2026-12-07T23-46-36-005Z_${sessionId}.jsonl`);

      const firstEntry = JSON.stringify({
        type: "custom_message",
        customType: "advisor",
        display: true,
        id: "adv-1",
        details: { notes: [{ note: "First check.", severity: "concern" }] },
      });
      const secondEntry = JSON.stringify({
        type: "custom_message",
        customType: "advisor",
        display: true,
        id: "adv-2",
        details: { notes: [{ note: "Blocker check.", severity: "blocker" }] },
      });

      const received: Array<AcpExternalNotice> = [];
      const gotFirst = yield* Deferred.make<void>();
      const gotSecond = yield* Deferred.make<void>();
      const watcherScope = yield* Scope.make();
      yield* watchOmpSessionNotices({
        sessionId,
        cwd,
        mode: "new",
        sessionsDir,
        homeDir,
        pollIntervalMs: 25,
        emit: (notice) =>
          Effect.sync(() => {
            received.push(notice);
            if (notice.id === "adv-1") Deferred.doneUnsafe(gotFirst, Effect.void);
            if (notice.id === "adv-2") Deferred.doneUnsafe(gotSecond, Effect.void);
          }),
      }).pipe(Effect.provideService(Scope.Scope, watcherScope), Effect.forkIn(watcherScope));

      yield* Effect.promise(() => NodeFSP.writeFile(sessionFile, `${firstEntry}\n`, "utf8"));
      yield* Deferred.await(gotFirst);

      // Simulate an atomic rewrite that keeps adv-1 and adds adv-2.
      yield* Effect.promise(() =>
        NodeFSP.writeFile(sessionFile, `${firstEntry}\n${secondEntry}\n`, "utf8"),
      );
      yield* Deferred.await(gotSecond);

      yield* Scope.close(watcherScope, Exit.void);

      expect(received.map((n) => n.id)).toEqual(["adv-1", "adv-2"]);
    }),
  );

  it.live(
    "skips historical advisor cards when attaching to an existing session and finds hashed dirs",
    () =>
      Effect.gen(function* () {
        const root = yield* Effect.acquireRelease(
          Effect.promise(() =>
            NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "omp-advisor-existing-")),
          ),
          (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
        );
        const sessionsDir = NodePath.join(root, "sessions");
        const hashedDir = NodePath.join(sessionsDir, "hashed-dir-1234");
        yield* Effect.promise(() => NodeFSP.mkdir(hashedDir, { recursive: true }));
        const sessionId = "01a252a3-3152-7666-8739-a0affdc521e2";
        const sessionFile = NodePath.join(hashedDir, `2026-12-07T22-32-36-000Z_${sessionId}.jsonl`);

        const oldEntry = JSON.stringify({
          type: "custom_message",
          customType: "advisor",
          display: true,
          id: "old-1",
          details: { notes: [{ note: "Old note.", severity: "note" }] },
        });
        const newEntry = JSON.stringify({
          type: "custom_message",
          customType: "advisor",
          display: true,
          id: "new-1",
          details: { notes: [{ note: "Fresh note.", severity: "concern" }] },
        });

        yield* Effect.promise(() => NodeFSP.writeFile(sessionFile, `${oldEntry}\n`, "utf8"));
        const located = yield* Effect.promise(() =>
          findOmpSessionFile(sessionsDir, sessionId, "/nonexistent/cwd"),
        );
        expect(located).toBe(sessionFile);

        const received: Array<AcpExternalNotice> = [];
        const ready = yield* Deferred.make<void>();
        const gotNew = yield* Deferred.make<void>();
        const watcherScope = yield* Scope.make();
        yield* watchOmpSessionNotices({
          sessionId,
          cwd: "/nonexistent/cwd",
          mode: "existing",
          sessionsDir,
          pollIntervalMs: 25,
          onReady: () => Deferred.succeed(ready, undefined).pipe(Effect.asVoid),
          emit: (notice) =>
            Effect.sync(() => {
              received.push(notice);
              if (notice.id === "new-1") Deferred.doneUnsafe(gotNew, Effect.void);
            }),
        }).pipe(Effect.provideService(Scope.Scope, watcherScope), Effect.forkIn(watcherScope));

        yield* Deferred.await(ready);
        yield* Effect.promise(() => NodeFSP.appendFile(sessionFile, `${newEntry}\n`, "utf8"));
        yield* Deferred.await(gotNew);

        yield* Scope.close(watcherScope, Exit.void);

        expect(received.map((n) => n.id)).toEqual(["new-1"]);
      }),
  );
});
