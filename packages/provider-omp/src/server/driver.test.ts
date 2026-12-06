import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { OmpDriver } from "./driver.ts";

const layerTest = Layer.mergeAll(
  TestProviderHost.layer({
    settings: { ...DEFAULT_SERVER_SETTINGS, enableProviderUpdateChecks: false },
    runBackgroundWork: false,
  }),
  IdAllocator.layer,
  McpProviderSessions.layer,
  Layer.succeed(
    ProviderEventLoggers.ProviderEventLoggers,
    ProviderEventLoggers.NoOpProviderEventLoggers,
  ),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const encoder = new TextEncoder();
const OUTPUTS: Record<string, string> = {
  "--version": "omp/19.4.6\n",
  "models --json": JSON.stringify({
    models: [
      {
        kind: "chat",
        selector: "anthropic/claude-opus-5-5",
        name: "Claude Opus 5.5",
        reasoning: true,
        thinking: ["low", "medium", "high", "xhigh", "max"],
      },
    ],
  }),
};

/** Answers `omp --version` and `omp models --json`, recording each command it started. */
function ompSpawner() {
  const launches: Array<string> = [];
  const spawner = ChildProcessSpawner.make((command) => {
    if (!ChildProcess.isStandardCommand(command)) return Effect.die("unexpected piped command");
    launches.push(command.command);
    const stdout = OUTPUTS[command.args.join(" ")];
    const code = ChildProcessSpawner.ExitCode(stdout === undefined ? 1 : 0);
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(900_000_011),
        exitCode: Effect.succeed(code),
        exitStatus: Effect.succeed({ _tag: "Exited", code }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: stdout === undefined ? Stream.empty : Stream.succeed(encoder.encode(stdout)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
  return { spawner, launches };
}

it.layer(layerTest)("OmpDriver", (it) => {
  it("is off until the user enables it", () => {
    assert.isFalse(OmpDriver.defaultConfig().enabled);
    assert.isFalse(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("omp"), config: {} }),
    );
  });

  it.effect("runs the configured binary and serves OMP's models as this instance", () =>
    Effect.gen(function* () {
      const { spawner, launches } = ompSpawner();
      const instance = yield* OmpDriver.create({
        instanceId: ProviderInstanceId.make("omp-work"),
        displayName: "OMP at work",
        accentColor: "#9362f4",
        environment: [],
        enabled: true,
        config: { ...OmpDriver.defaultConfig(), binaryPath: "~/bin/omp" },
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(HostProcess.HomeDirectory, "/home/tester"),
      );
      yield* instance.snapshot.refresh;
      const snapshot = yield* instance.snapshot.getSnapshot;

      assert.deepEqual(launches, ["/home/tester/bin/omp", "/home/tester/bin/omp"]);
      assert.strictEqual(snapshot.driver, "omp");
      assert.strictEqual(snapshot.instanceId, "omp-work");
      assert.strictEqual(snapshot.displayName, "OMP at work");
      assert.strictEqual(snapshot.status, "ready");
      assert.strictEqual(snapshot.version, "19.4.6");
      assert.deepEqual(
        snapshot.models.map((model) => model.slug),
        ["default", "anthropic/claude-opus-5-5"],
      );
    }),
  );
});
