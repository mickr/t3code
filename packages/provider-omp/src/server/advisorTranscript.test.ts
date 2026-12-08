// @effect-diagnostics nodeBuiltinImport:off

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
  parseOmpAdvisorLine,
  resolveOmpSessionsDir,
  watchOmpAdvisorNotices,
} from "./advisorTranscript.ts";

describe("parseOmpAdvisorLine", () => {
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

    const notice = parseOmpAdvisorLine(line);
    expect(notice).not.toBeNull();
    expect(notice?.id).toBe("ec276235");
    expect(notice?.level).toBe("warning");
    expect(notice?.title).toBe("Advisor · Concern");
    expect(notice?.message).toBe("Check AppUpdater.swift:14.");
    expect(notice?.advisory).toEqual({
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

    const notice = parseOmpAdvisorLine(line);
    expect(notice?.level).toBe("error");
    expect(notice?.title).toBe("Advisor · 1 blocker · 1 concern · 1 nit");
    expect(notice?.advisory).toEqual({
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

    const notice = parseOmpAdvisorLine(line);
    expect(notice?.level).toBe("error");
    expect(notice?.message).toBe("Fix the migration before pushing.");
    expect(notice?.advisory).toEqual({
      notes: [{ note: "Fix the migration before pushing.", severity: "blocker" }],
    });
  });

  it("ignores hidden or non-advisor entries", () => {
    expect(
      parseOmpAdvisorLine(
        JSON.stringify({
          type: "custom_message",
          customType: "advisor",
          display: false,
          details: { notes: [{ note: "Hidden", severity: "note" }] },
        }),
      ),
    ).toBeNull();

    expect(
      parseOmpAdvisorLine(
        JSON.stringify({
          type: "message",
          message: { role: "assistant", content: [{ type: "text", text: "advisor mentioned" }] },
        }),
      ),
    ).toBeNull();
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

describe("watchOmpAdvisorNotices", () => {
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
      yield* watchOmpAdvisorNotices({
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
      expect(received[1]?.level).toBe("error");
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
        yield* watchOmpAdvisorNotices({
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
