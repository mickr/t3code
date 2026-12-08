import {
  type ModelCapabilities,
  ProviderDriverKind,
  type ProviderOptionDescriptor,
  type ServerProviderModel,
  type ServerProviderSkill,
  type ServerProviderSlashCommand,
} from "@t3tools/contracts";
import { matchInlineSkills } from "@t3tools/shared/inlineSkills";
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

const OMP_SKILL_COMMAND_PREFIX = "skill:";

export interface OmpAdvertisedCommands {
  readonly slashCommands: ReadonlyArray<ServerProviderSlashCommand>;
  readonly skills: ReadonlyArray<ServerProviderSkill>;
}

/**
 * The commands an OMP session advertises, split the way the composer offers them: `skill:<name>`
 * commands become skills (the `$` picker and message chips), everything else stays a slash command.
 */
export function ompAdvertisedCommands(
  commands: ReadonlyArray<{
    readonly name: string;
    readonly description?: string | null | undefined;
    readonly input?: { readonly hint?: string | null | undefined } | null | undefined;
  }>,
): OmpAdvertisedCommands {
  const seen = new Set<string>();
  const slashCommands: Array<ServerProviderSlashCommand> = [];
  const skills: Array<ServerProviderSkill> = [];
  for (const command of commands) {
    const name = command.name.trim();
    const key = name.toLowerCase();
    // T3 Code's own `/model` opens the model picker; OMP's only prints the selection.
    if (key === "model") continue;
    if (name.length === 0 || name.length > MAX_COMMAND_NAME_LENGTH || seen.has(key)) continue;
    seen.add(key);
    const description = command.description?.trim().slice(0, MAX_COMMAND_TEXT_LENGTH).trim();
    if (key.startsWith(OMP_SKILL_COMMAND_PREFIX)) {
      const skillName = name.slice(OMP_SKILL_COMMAND_PREFIX.length).trim();
      if (skillName.length === 0) continue;
      skills.push({
        name: skillName,
        ...(description ? { description } : {}),
        path: `acp://skill/${encodeURIComponent(skillName)}`,
        scope: "agent",
        enabled: true,
      });
      continue;
    }
    const hint = command.input?.hint?.trim().slice(0, MAX_COMMAND_TEXT_LENGTH).trim();
    slashCommands.push({
      name,
      ...(description ? { description } : {}),
      ...(hint ? { input: { hint } } : {}),
    });
  }
  return { slashCommands, skills };
}

/**
 * The composer writes a picked skill as `$<name>`; OMP runs a skill from `/skill:<name>`
 * anywhere in the prompt. Only names OMP advertised as skills are rewritten.
 */
export function ompSkillPromptText(
  text: string,
  skills: ReadonlyArray<ServerProviderSkill>,
): string {
  let rewritten = "";
  let cursor = 0;
  for (const match of matchInlineSkills(text, skills)) {
    rewritten += `${text.slice(cursor, match.start)}/skill:${match.skill.name}`;
    cursor = match.end;
  }
  return cursor === 0 ? text : rewritten + text.slice(cursor);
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
