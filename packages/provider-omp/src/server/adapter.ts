import {
  ProviderDriverKind,
  type OrchestrationV2ProviderCapabilities,
  type ServerProviderSkill,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation, type SelfInvocation } from "@t3tools/shared/nodeRuntime";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpErrors from "effect-acp/errors";

import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  AcpProviderCapabilitiesV2,
  makeAcpAdapterV2,
  type AcpAdapterV2RuntimeInput,
} from "@t3tools/provider-acp/server/adapter";
import { makeAcpNativeLoggerFactory } from "@t3tools/provider-acp/server/nativeLogging";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "@t3tools/provider-core/server/adapterDriver";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import type * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import type * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { OmpSettings } from "../settings.ts";
import { ompAdvertisedCommands, type OmpAdvertisedCommands, ompSkillPromptText } from "./status.ts";
import { resolveOmpSessionsDir, watchOmpSessionNotices } from "./sessionNotices.ts";
import { extractOmpElicitationForm } from "./elicitation.ts";

const OMP_PROVIDER = ProviderDriverKind.make("omp");
const DEFAULT_OMP_SETTINGS = Schema.decodeSync(OmpSettings)({});

/**
 * What OMP's `initialize` and `session/new` offer (omp 19.4.6): `session/load`
 * and `session/fork`, MCP servers, and a `model` select. The shared adapter
 * reads the same from each session's handshake; these hold before one starts.
 */
const OmpProviderCapabilitiesV2 = {
  ...AcpProviderCapabilitiesV2,
  sessions: {
    ...AcpProviderCapabilitiesV2.sessions,
    supportsModelSwitchInSession: true,
  },
  threads: {
    ...AcpProviderCapabilitiesV2.threads,
    canReadThreadSnapshot: true,
    canForkThread: true,
  },
  tools: {
    ...AcpProviderCapabilitiesV2.tools,
    supportsMcpTools: true,
  },
  checkpointing: {
    ...AcpProviderCapabilitiesV2.checkpointing,
    providerCanReadConversationSnapshot: true,
  },
} satisfies OrchestrationV2ProviderCapabilities;

type OmpAcpRuntimeInput = Omit<AcpAdapterV2RuntimeInput, "runtimePolicy" | "processEnvironment">;

/** Starts `omp acp`. OMP authenticates from the credentials under `~/.omp`. */
const makeOmpAcpRuntime = Effect.fn("OmpAdapterV2.makeOmpAcpRuntime")(function* (
  input: OmpAcpRuntimeInput & {
    readonly settings: Pick<OmpSettings, "binaryPath">;
    readonly environment: NodeJS.ProcessEnv;
  },
): Effect.fn.Return<
  AcpSessionRuntime.AcpSessionRuntime["Service"],
  EffectAcpErrors.AcpError,
  ChildProcessSpawner.ChildProcessSpawner | SecureRandom.SecureRandom | Scope.Scope
> {
  const { settings, environment, ...runtimeOptions } = input;
  const context = yield* Layer.build(
    AcpSessionRuntime.layer({
      ...runtimeOptions,
      spawn: {
        command: settings.binaryPath || "omp",
        args: ["acp"],
        cwd: input.cwd,
        env: environment,
      },
    }),
  );
  return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(Effect.provide(context));
});

/** Receives the commands a session advertises: OMP's own and its extensions', plus its skills. */
export type OmpAvailableCommandsListener = (commands: OmpAdvertisedCommands) => Effect.Effect<void>;

export interface OmpAdapterV2Options {
  readonly instanceId: Parameters<typeof makeAcpAdapterV2>[0]["instanceId"];
  readonly settings: OmpSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly selfInvocation: SelfInvocation;
  readonly nativeLogging?: Parameters<typeof makeAcpAdapterV2>[0]["nativeLogging"];
  /** Replaces the `omp acp` launch (replay tests). */
  readonly makeRuntime?: Parameters<typeof makeAcpAdapterV2>[0]["flavor"]["makeRuntime"];
  readonly onAvailableCommandsUpdate?: OmpAvailableCommandsListener;
}

const CURRENCY_SIGIL = /\p{Sc}/u;
const ADVERTISED_SKILLS_WAIT = "2 seconds";

const makeOmpAdapterV2 = Effect.fn("makeOmpAdapterV2")(function* (options: OmpAdapterV2Options) {
  // Unset until a session advertises; the picker can offer cached skills before that.
  const advertisedSkills = yield* SubscriptionRef.make<
    Option.Option<ReadonlyArray<ServerProviderSkill>>
  >(Option.none());
  return yield* makeAcpAdapterV2({
    instanceId: options.instanceId,
    flavor: {
      driver: OMP_PROVIDER,
      runtimeHarness: "OMP",
      capabilities: OmpProviderCapabilitiesV2,
      makeRuntime:
        options.makeRuntime ??
        (({ runtimePolicy: _runtimePolicy, processEnvironment, ...input }) =>
          makeOmpAcpRuntime({
            ...input,
            settings: options.settings,
            environment: { ...options.environment, ...processEnvironment },
          })),
      // OMP advertises `compact` among its session commands.
      compactViaAdvertisedCommand: true,
      extractElicitationForm: extractOmpElicitationForm,
      // OMP's ACP server drops custom messages live; tail the session JSONL instead.
      watchSessionNotices: ({ sessionId, cwd, mode, emit }) =>
        watchOmpSessionNotices({
          sessionId,
          cwd,
          mode,
          sessionsDir: resolveOmpSessionsDir(options.environment),
          emit,
        }),
      onAvailableCommandsUpdate: (commands) => {
        const advertised = ompAdvertisedCommands(commands);
        return SubscriptionRef.set(advertisedSkills, Option.some(advertised.skills)).pipe(
          Effect.andThen(options.onAvailableCommandsUpdate?.(advertised) ?? Effect.void),
        );
      },
      // Runs after the session is active. A first prompt after a restart can beat that session's
      // `available_commands_update`, so a `$` token waits briefly for the list.
      rewriteUserText: (text) =>
        !CURRENCY_SIGIL.test(text)
          ? Effect.succeed(text)
          : SubscriptionRef.changes(advertisedSkills).pipe(
              Stream.filter(Option.isSome),
              Stream.map((skills) => skills.value),
              Stream.runHead,
              Effect.timeoutOption(ADVERTISED_SKILLS_WAIT),
              Effect.map((skills) =>
                ompSkillPromptText(
                  text,
                  Option.getOrElse(Option.flatten(skills), () => []),
                ),
              ),
            ),
    },
    selfInvocation: options.selfInvocation,
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
  });
});

export type OmpAdapterV2DriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | Path.Path
  | McpProviderSessions.McpProviderSessions
  | ProviderEventLoggers.ProviderEventLoggers
  | ProviderHost.ProviderHost;

export const OmpAdapterV2Driver = {
  driverKind: OMP_PROVIDER,
  configSchema: OmpSettings,
  defaultConfig: (): OmpSettings => DEFAULT_OMP_SETTINGS,
  create: Effect.fn("OmpAdapterV2Driver.create")(
    function* (
      input: ProviderAdapterDriverCreateInput<OmpSettings> & {
        readonly onAvailableCommandsUpdate?: OmpAvailableCommandsListener;
      },
    ) {
      const providerEventLoggers = yield* ProviderEventLoggers.ProviderEventLoggers;
      const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
      return yield* makeOmpAdapterV2({
        instanceId: input.instanceId,
        settings: { ...input.config, enabled: input.enabled },
        environment: yield* mergeProviderInstanceEnvironment(
          input.environment,
          yield* HostProcess.Environment,
        ),
        selfInvocation: yield* resolveSelfInvocation(),
        ...(input.onAvailableCommandsUpdate === undefined
          ? {}
          : { onAvailableCommandsUpdate: input.onAvailableCommandsUpdate }),
        nativeLogging: (threadId) =>
          makeNativeLogger({
            nativeEventLogger: providerEventLoggers.native,
            provider: OMP_PROVIDER,
            threadId,
          }),
      });
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterDriverCreateError({
              driver: OMP_PROVIDER,
              instanceId: input.instanceId,
              detail: "Failed to create OMP ACP adapter.",
              cause,
            }),
        ),
      ),
  ),
} satisfies ProviderAdapterDriver<OmpSettings, OmpAdapterV2DriverEnv>;
