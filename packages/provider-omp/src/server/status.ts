import {
  type ModelCapabilities,
  ProviderDriverKind,
  type ProviderOptionDescriptor,
  type ServerProviderModel,
  type ServerProviderSlashCommand,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";

import {
  AUTH_PROBE_TIMEOUT_MS,
  buildSelectOptionDescriptor,
  buildServerProvider,
  COMPACT_SLASH_COMMAND,
  isCommandMissingCause,
  parseCliVersionResult,
  type ProviderProbeResult,
  providerModelsFromSettings,
  providerProbeEnvironment,
  resolveProviderProbeTimeoutMs,
  type ServerProviderDraft,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import type { OmpSettings } from "../settings.ts";

const OMP_DRIVER_KIND = ProviderDriverKind.make("omp");
// OMP's `mode` option offers `plan`, which the shared ACP adapter selects for plan turns.
const OMP_PRESENTATION = { displayName: "OMP", showInteractionModeToggle: true } as const;
const EMPTY_CAPABILITIES: ModelCapabilities = createModelCapabilities({ optionDescriptors: [] });
const VERSION_PROBE_TIMEOUT_MS = 10_000;

/** OMP's `thinking` session option (category `thought_level`). */
const OMP_THINKING_OPTION_ID = "thinking";

/**
 * Leaves OMP on the model it is configured to start with: the shared ACP adapter
 * sends no `model` write for `default`.
 */
const OMP_DEFAULT_MODEL: ServerProviderModel = {
  slug: "default",
  name: "OMP default",
  isCustom: false,
  isDefault: true,
  capabilities: EMPTY_CAPABILITIES,
};

const THINKING_LABELS: Readonly<Record<string, string>> = {
  off: "Off",
  auto: "Auto",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

const OmpModelList = Schema.fromJsonString(
  Schema.Struct({
    models: Schema.Array(
      Schema.Struct({
        kind: Schema.String,
        selector: Schema.String,
        name: Schema.String,
        reasoning: Schema.optional(Schema.Boolean),
        thinking: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
      }),
    ),
  }),
);
const decodeOmpModelList = Schema.decodeUnknownOption(OmpModelList);
type OmpListedModel = (typeof OmpModelList.Type)["models"][number];

/**
 * A reasoning model's `thinking` choices, in the order OMP's session offers them:
 * off and auto, then the levels `omp models` lists for the model.
 */
function ompThinkingDescriptor(model: OmpListedModel): ProviderOptionDescriptor | undefined {
  if (model.reasoning !== true) return undefined;
  const levels = [...new Set(["off", "auto", ...(model.thinking ?? [])])];
  return {
    ...buildSelectOptionDescriptor({
      id: OMP_THINKING_OPTION_ID,
      label: "Thinking",
      options: levels.map((level) => ({
        value: level,
        label: THINKING_LABELS[level] ?? level,
        ...(level === "auto" ? { description: "Auto-detect per prompt" } : {}),
      })),
    }),
    role: "reasoning",
  };
}

/**
 * Reads `omp models --json`: the chat models OMP can run with the credentials
 * under `~/.omp`, keyed by the selector its ACP `model` option takes. Undefined
 * when the output is not that list; an empty list means no provider is signed in.
 */
function ompModelsFromList(stdout: string): ReadonlyArray<ServerProviderModel> | undefined {
  const list = Option.getOrUndefined(decodeOmpModelList(stdout.trim()));
  if (list === undefined) return undefined;
  return list.models.flatMap((model) => {
    if (model.kind !== "chat" || model.selector.trim().length === 0) return [];
    const thinking = ompThinkingDescriptor(model);
    return [
      {
        slug: model.selector,
        name: model.name.trim() || model.selector,
        isCustom: false,
        capabilities: createModelCapabilities({
          optionDescriptors: thinking === undefined ? [] : [thinking],
        }),
      },
    ];
  });
}

const MAX_COMMAND_NAME_LENGTH = 128;
// The menu shows one line per command, and a user's skills run to well over a hundred entries.
const MAX_COMMAND_TEXT_LENGTH = 256;

/**
 * The commands an OMP session advertises, as the composer lists them. Skills and extension
 * commands stay slash commands under OMP's own names (`skill:tdd`), which is how OMP runs them.
 */
export function ompSlashCommands(
  commands: ReadonlyArray<{
    readonly name: string;
    readonly description?: string | null | undefined;
    readonly input?: { readonly hint?: string | null | undefined } | null | undefined;
  }>,
): ReadonlyArray<ServerProviderSlashCommand> {
  const seen = new Set<string>();
  return commands.flatMap((command) => {
    const name = command.name.trim();
    const key = name.toLowerCase();
    // T3 Code's own `/model` opens the model picker; OMP's only prints the selection.
    if (key === "model") return [];
    if (name.length === 0 || name.length > MAX_COMMAND_NAME_LENGTH || seen.has(key)) return [];
    seen.add(key);
    const description = command.description?.trim().slice(0, MAX_COMMAND_TEXT_LENGTH).trim();
    const hint = command.input?.hint?.trim().slice(0, MAX_COMMAND_TEXT_LENGTH).trim();
    return [
      {
        name,
        ...(description ? { description } : {}),
        ...(hint ? { input: { hint } } : {}),
      },
    ];
  });
}

const snapshot = (
  settings: OmpSettings,
  checkedAt: string,
  probe: ProviderProbeResult,
  listed: ReadonlyArray<ServerProviderModel> = [],
) =>
  buildServerProvider({
    driver: OMP_DRIVER_KIND,
    presentation: OMP_PRESENTATION,
    enabled: settings.enabled,
    checkedAt,
    models: providerModelsFromSettings(
      [OMP_DEFAULT_MODEL, ...listed],
      settings.customModels,
      EMPTY_CAPABILITIES,
    ),
    // Holds until a session advertises OMP's full list; `compact` is always in it.
    slashCommands: [COMPACT_SLASH_COMMAND],
    probe,
  });

export const buildInitialOmpProviderSnapshot = Effect.fn(
  "OmpProvider.buildInitialOmpProviderSnapshot",
)(function* (settings: OmpSettings): Effect.fn.Return<ServerProviderDraft> {
  const now = yield* DateTime.now;
  return snapshot(settings, DateTime.formatIso(now), {
    installed: settings.enabled,
    version: null,
    status: "warning",
    auth: { status: "unknown" },
    message: settings.enabled
      ? "Checking OMP availability..."
      : "OMP is disabled in T3 Code settings.",
  });
});

const runOmp = Effect.fn("OmpProvider.runOmp")(function* (
  settings: OmpSettings,
  args: ReadonlyArray<string>,
  environment: NodeJS.ProcessEnv,
) {
  const command = settings.binaryPath || "omp";
  const spawnCommand = yield* resolveSpawnCommand(command, args, { env: environment });
  return yield* spawnAndCollect(
    command,
    ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      env: environment,
      shell: spawnCommand.shell,
    }),
  );
});

export const checkOmpProviderStatus = Effect.fn("checkOmpProviderStatus")(function* (
  settings: OmpSettings,
  environment: NodeJS.ProcessEnv,
): Effect.fn.Return<ServerProviderDraft, never, ChildProcessSpawner.ChildProcessSpawner> {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  if (!settings.enabled) {
    return snapshot(settings, checkedAt, {
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: "OMP is disabled in T3 Code settings.",
    });
  }

  const probeEnvironment = providerProbeEnvironment(environment);
  const versionResult = yield* runOmp(settings, ["--version"], probeEnvironment).pipe(
    Effect.timeoutOption(
      resolveProviderProbeTimeoutMs("omp", VERSION_PROBE_TIMEOUT_MS, environment),
    ),
    Effect.result,
  );
  if (Result.isFailure(versionResult) || Option.isNone(versionResult.success)) {
    const missing = Result.isFailure(versionResult) && isCommandMissingCause(versionResult.failure);
    return snapshot(settings, checkedAt, {
      installed: !missing,
      version: null,
      status: "error",
      auth: { status: "unknown" },
      message: missing
        ? "OMP (`omp`) is not installed or not on PATH. Install it with `curl -fsSL https://omp.sh/install | sh`."
        : "Failed to run `omp --version`.",
    });
  }
  const versionOutput = versionResult.success.value;
  const version = parseCliVersionResult(versionOutput);
  if (versionOutput.code !== 0) {
    return snapshot(settings, checkedAt, {
      installed: true,
      version,
      status: "error",
      auth: { status: "unknown" },
      message: "OMP is installed but failed to run.",
    });
  }

  // OMP lists models only for providers it holds credentials for, so the list is its sign-in state.
  const modelsResult = yield* runOmp(settings, ["models", "--json"], probeEnvironment).pipe(
    Effect.timeoutOption(resolveProviderProbeTimeoutMs("omp", AUTH_PROBE_TIMEOUT_MS, environment)),
    Effect.result,
  );
  const modelsOutput = Result.isSuccess(modelsResult)
    ? Option.getOrUndefined(modelsResult.success)
    : undefined;
  const listed = modelsOutput?.code === 0 ? ompModelsFromList(modelsOutput.stdout) : undefined;
  if (listed === undefined) {
    return snapshot(settings, checkedAt, {
      installed: true,
      version,
      status: "warning",
      auth: { status: "unknown" },
      message: "Could not read OMP's models. Run `omp models` to check.",
    });
  }
  if (listed.length === 0) {
    return snapshot(settings, checkedAt, {
      installed: true,
      version,
      status: "error",
      auth: { status: "unauthenticated" },
      message: "Run `omp login` to sign in to a model provider.",
    });
  }
  return snapshot(
    settings,
    checkedAt,
    { installed: true, version, status: "ready", auth: { status: "authenticated" } },
    listed,
  );
});
