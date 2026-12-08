import { assert, describe, it } from "@effect/vitest";
import type { ServerProviderModel } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { OmpSettings } from "../settings.ts";
import { checkOmpProviderStatus, ompAdvertisedCommands, ompSkillPromptText } from "./status.ts";

const encoder = new TextEncoder();
const settings = Schema.decodeSync(OmpSettings)({ enabled: true, binaryPath: "/opt/omp/bin/omp" });
const disabledSettings = Schema.decodeSync(OmpSettings)({ enabled: false });

// Entries recorded from `omp models --json` on omp 19.4.6, plus one non-chat entry.
const MODELS_JSON = JSON.stringify({
  models: [
    {
      provider: "anthropic",
      kind: "chat",
      id: "claude-haiku-4-5",
      selector: "anthropic/claude-haiku-4-5",
      name: "Claude Haiku 4.5",
      contextWindow: 200000,
      maxTokens: 64000,
      reasoning: true,
      thinking: ["minimal", "low", "medium", "high", "xhigh"],
      input: ["text", "image"],
      cost: { cacheRead: 0.1, cacheWrite: 1.25, input: 1, output: 5 },
      pricingStatus: "fixed",
      compat: null,
    },
    {
      provider: "apple",
      kind: "chat",
      id: "on-device",
      selector: "apple/on-device",
      name: "Apple AFM 3 Core Advanced",
      contextWindow: 8192,
      maxTokens: 8192,
      reasoning: false,
      thinking: null,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      pricingStatus: "unknown",
      compat: null,
    },
    {
      provider: "xai-oauth",
      kind: "chat",
      id: "grok-4.20-0309-reasoning",
      selector: "xai-oauth/grok-4.20-0309-reasoning",
      name: "Grok 4.20 (Reasoning)",
      reasoning: true,
      thinking: null,
    },
    {
      provider: "xai-oauth",
      kind: "image",
      id: "grok-imagine",
      selector: "xai-oauth/grok-imagine",
      name: "Grok Imagine",
      reasoning: false,
      thinking: null,
    },
  ],
});

type CliAnswer = { readonly stdout: string; readonly code: number } | "missing";

function exitedProcess(output: { readonly stdout: string; readonly code: number }) {
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(900_000_010),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(output.code)),
    exitStatus: Effect.succeed({
      _tag: "Exited",
      code: ChildProcessSpawner.ExitCode(output.code),
    }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout:
      output.stdout.length === 0 ? Stream.empty : Stream.succeed(encoder.encode(output.stdout)),
    stderr: Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

/** Answers `omp` invocations by their arguments and records each command line that ran. */
const check = (answers: Record<string, CliAnswer>, ompSettings: OmpSettings = settings) =>
  Effect.gen(function* () {
    const invoked: Array<string> = [];
    const spawner = ChildProcessSpawner.make((command) => {
      if (!ChildProcess.isStandardCommand(command)) return Effect.die("unexpected piped command");
      const args = command.args.join(" ");
      invoked.push(`${command.command} ${args}`);
      const answer = answers[args] ?? { stdout: "", code: 127 };
      return answer === "missing"
        ? Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "ChildProcess",
              method: "spawn",
            }),
          )
        : Effect.succeed(exitedProcess(answer));
    });
    const snapshot = yield* checkOmpProviderStatus(ompSettings, {}).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    return { snapshot, invoked };
  });

const thinkingChoices = (model: ServerProviderModel | undefined) =>
  model?.capabilities?.optionDescriptors?.flatMap((descriptor) =>
    descriptor.type === "select" ? descriptor.options.map((option) => option.id) : [],
  );

describe("checkOmpProviderStatus", () => {
  it.effect("lists OMP's chat models after OMP default, each with its thinking levels", () =>
    Effect.gen(function* () {
      const { snapshot, invoked } = yield* check({
        "--version": { stdout: "omp/19.4.6\n", code: 0 },
        "models --json": { stdout: MODELS_JSON, code: 0 },
      });

      assert.deepEqual(invoked, ["/opt/omp/bin/omp --version", "/opt/omp/bin/omp models --json"]);
      assert.strictEqual(snapshot.status, "ready");
      assert.strictEqual(snapshot.installed, true);
      assert.strictEqual(snapshot.version, "19.4.6");
      assert.deepEqual(snapshot.auth, { status: "authenticated" });
      assert.deepEqual(
        snapshot.models.map((model) => [model.slug, model.name]),
        [
          ["default", "OMP default"],
          ["anthropic/claude-haiku-4-5", "Claude Haiku 4.5"],
          ["apple/on-device", "Apple AFM 3 Core Advanced"],
          ["xai-oauth/grok-4.20-0309-reasoning", "Grok 4.20 (Reasoning)"],
        ],
      );
      const [ompDefault, haiku, appleOnDevice, grokReasoning] = snapshot.models;
      // OMP picks the default model's thinking level itself.
      assert.deepEqual(ompDefault?.capabilities?.optionDescriptors, []);
      const descriptor = haiku?.capabilities?.optionDescriptors?.[0];
      assert.deepInclude(descriptor, { id: "thinking", type: "select", role: "reasoning" });
      // No current value is invented: OMP's session reports the level it starts at.
      assert.notProperty(descriptor, "currentValue");
      assert.deepEqual(thinkingChoices(haiku), [
        "off",
        "auto",
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
      ]);
      assert.deepEqual(thinkingChoices(appleOnDevice), []);
      assert.deepEqual(thinkingChoices(grokReasoning), ["off", "auto"]);
    }),
  );

  it.effect("asks for omp login when OMP lists no models", () =>
    Effect.gen(function* () {
      const { snapshot } = yield* check({
        "--version": { stdout: "omp/19.4.6\n", code: 0 },
        "models --json": { stdout: '{"models":[]}\n', code: 0 },
      });

      assert.strictEqual(snapshot.status, "error");
      assert.deepEqual(snapshot.auth, { status: "unauthenticated" });
      assert.include(snapshot.message ?? "", "omp login");
      assert.deepEqual(
        snapshot.models.map((model) => model.slug),
        ["default"],
      );
    }),
  );

  it.effect("reports OMP as not installed, with the install command, when omp is missing", () =>
    Effect.gen(function* () {
      const { snapshot, invoked } = yield* check({ "--version": "missing" });

      assert.strictEqual(snapshot.installed, false);
      assert.strictEqual(snapshot.status, "error");
      assert.include(snapshot.message ?? "", "curl -fsSL https://omp.sh/install | sh");
      assert.deepEqual(invoked, ["/opt/omp/bin/omp --version"]);
    }),
  );

  it.effect("keeps the sign-in unknown when OMP's model list can't be read", () =>
    Effect.gen(function* () {
      const { snapshot } = yield* check({
        "--version": { stdout: "omp/19.4.6\n", code: 0 },
        "models --json": { stdout: "Error: config is invalid\n", code: 1 },
      });

      assert.strictEqual(snapshot.installed, true);
      assert.strictEqual(snapshot.status, "warning");
      assert.deepEqual(snapshot.auth, { status: "unknown" });
      assert.include(snapshot.message ?? "", "omp models");
    }),
  );

  it.effect("runs nothing while OMP is disabled", () =>
    Effect.gen(function* () {
      const { snapshot, invoked } = yield* check({}, disabledSettings);

      assert.deepEqual(invoked, []);
      assert.strictEqual(snapshot.status, "disabled");
    }),
  );
});

// Entries recorded from an `omp acp` session's `available_commands_update` on omp 19.4.6.
it("offers OMP's skill commands as skills and keeps the rest as slash commands", () => {
  assert.deepEqual(
    ompAdvertisedCommands([
      {
        name: "compact",
        description: "Compact the conversation",
        input: { hint: "[soft|remote|snapcompact|handoff] [focus]" },
      },
      {
        name: "skill:tdd",
        description: "Use only when the user explicitly asks for TDD",
        input: { hint: "arguments" },
      },
      { name: "Skill:TDD", description: "the same skill again" },
      { name: "skill:voice", description: " " },
      { name: "autoresearch", description: " ", input: null },
      { name: "model", description: "Show current model selection", input: { hint: "[model]" } },
      { name: "Compact", description: "a second command by the same name" },
    ]),
    {
      slashCommands: [
        {
          name: "compact",
          description: "Compact the conversation",
          input: { hint: "[soft|remote|snapcompact|handoff] [focus]" },
        },
        { name: "autoresearch" },
      ],
      skills: [
        {
          name: "tdd",
          description: "Use only when the user explicitly asks for TDD",
          path: "acp://skill/tdd",
          scope: "agent",
          enabled: true,
        },
        { name: "voice", path: "acp://skill/voice", scope: "agent", enabled: true },
      ],
    },
  );
});

it("sends a picked skill to OMP as the /skill: command it runs", () => {
  const { skills } = ompAdvertisedCommands([{ name: "skill:voice" }, { name: "skill:tdd" }]);
  assert.strictEqual(
    ompSkillPromptText("$voice rewrite this", skills),
    "/skill:voice rewrite this",
  );
  assert.strictEqual(
    ompSkillPromptText("Draft it, then $tdd and $voice", skills),
    "Draft it, then /skill:tdd and /skill:voice",
  );
  assert.strictEqual(ompSkillPromptText("Pay $100 and $unknown", skills), "Pay $100 and $unknown");
});
