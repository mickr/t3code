// oxlint-disable effecttsgo/node-builtin-import -- Tails OMP session JSONL files directly with Node fs watchers and byte-offset reads at the adapter boundary.

import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  OrchestrationV2BackgroundJob,
  type OrchestrationV2AdvisoryNote,
  type OrchestrationV2AdvisorySeverity,
  OrchestrationV2JobOutputReport,
  OrchestrationV2LateDiagnosticsFile,
  type OrchestrationV2NoticeCard,
  OrchestrationV2ProcessExit,
  OrchestrationV2SkillLoadedCard,
} from "@t3tools/contracts";
import type { AcpExternalNotice } from "@t3tools/provider-acp/server/adapter";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";

const SEVERITY_ORDER: ReadonlyArray<OrchestrationV2AdvisorySeverity> = [
  "blocker",
  "concern",
  "nit",
  "note",
];

const SEVERITY_LABEL: Record<OrchestrationV2AdvisorySeverity, string> = {
  blocker: "Blocker",
  concern: "Concern",
  nit: "Nit",
  note: "Note",
};

const DEFAULT_POLL_INTERVAL_MS = 750;
const MAX_OUTPUT_LENGTH = 4000;

const isSessionNoticeEntry = Schema.is(
  Schema.Struct({
    type: Schema.Literal("custom_message"),
    customType: Schema.String,
    display: Schema.optional(Schema.Boolean),
    content: Schema.optional(Schema.Unknown),
    details: Schema.optional(Schema.Unknown),
    id: Schema.optional(Schema.String),
    timestamp: Schema.optional(Schema.String),
  }),
);

const isAsyncResultDetails = Schema.is(
  Schema.Struct({
    jobs: Schema.Array(
      Schema.Struct({
        jobId: Schema.String,
        type: Schema.String,
        status: Schema.String,
        label: Schema.String,
        durationMs: OrchestrationV2BackgroundJob.fields.durationMs,
        intent: Schema.optional(Schema.NullOr(Schema.String)),
        agentId: Schema.optional(Schema.String),
        exitCode: Schema.optional(Schema.NullOr(Schema.Int)),
      }),
    ),
  }),
);

const isAsyncNotifyDetails = Schema.is(
  Schema.Struct({
    reports: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        type: Schema.String,
        pattern: Schema.optional(Schema.String),
        lines: Schema.Array(Schema.String),
        omitted: OrchestrationV2JobOutputReport.fields.omitted,
        running: Schema.Boolean,
        stopped: Schema.Boolean,
      }),
    ),
  }),
);

const isIncomingDetails = Schema.is(
  Schema.Struct({
    id: Schema.String,
    from: Schema.String,
    message: Schema.String,
    fromParent: Schema.optional(Schema.Boolean),
    broadcast: Schema.optional(Schema.Boolean),
  }),
);
const isRelayDetails = Schema.is(
  Schema.Struct({
    from: Schema.String,
    fromLabel: Schema.optional(Schema.String),
    to: Schema.String,
    body: Schema.String,
  }),
);
const isWorkpoolDetails = Schema.is(
  Schema.Struct({ pool: Schema.String, to: Schema.String, body: Schema.String }),
);
const isCollabDetails = Schema.is(Schema.Struct({ from: Schema.String }));
const isLaunchCompletionDetails = Schema.is(
  Schema.Struct({
    daemons: Schema.Array(
      Schema.Struct({
        // Archived OMP builds wrote `name`; current ones write the supervisor unit (`key`, `label`).
        name: Schema.optional(Schema.String),
        key: Schema.optional(Schema.String),
        label: Schema.optional(Schema.String),
        state: Schema.String,
        exitCode: Schema.optional(Schema.NullOr(Schema.Int)),
        restartCount: Schema.optional(OrchestrationV2ProcessExit.fields.restartCount),
      }),
    ),
  }),
);
const isLateDiagnosticDetails = Schema.is(
  Schema.Struct({ files: Schema.Array(OrchestrationV2LateDiagnosticsFile) }),
);
const isSkillPromptDetails = Schema.is(
  Schema.Struct({
    name: OrchestrationV2SkillLoadedCard.fields.name,
    path: OrchestrationV2SkillLoadedCard.fields.path,
  }),
);

type NoticeContent = Pick<AcpExternalNotice, "level" | "title" | "message"> & {
  readonly card: OrchestrationV2NoticeCard;
};

function normalizeSeverity(value: unknown): OrchestrationV2AdvisorySeverity {
  if (value === "blocker" || value === "concern" || value === "nit" || value === "note") {
    return value;
  }
  return "note";
}

function normalizeAdvisorName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed === "default") return undefined;
  return trimmed;
}

function extractTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) => {
      if (
        typeof block === "object" &&
        block !== null &&
        "text" in block &&
        typeof block.text === "string"
      ) {
        return [block.text];
      }
      return [];
    })
    .join("\n");
}

function parseNotesFromContent(content: unknown): ReadonlyArray<OrchestrationV2AdvisoryNote> {
  const raw = extractTextContent(content).trim();
  if (raw.length === 0) return [];
  const tagPattern = /<advisory\b([^>]*)>([\s\S]*?)<\/advisory>/gi;
  const parsed: Array<OrchestrationV2AdvisoryNote> = [];
  for (const match of raw.matchAll(tagPattern)) {
    const attrs = match[1] ?? "";
    const body = (match[2] ?? "").trim();
    if (body.length === 0) continue;
    const severityMatch = /\bseverity="([^"]+)"/i.exec(attrs);
    const advisorMatch = /\badvisor="([^"]+)"/i.exec(attrs);
    const severity = normalizeSeverity(severityMatch?.[1]?.toLowerCase());
    const advisor = normalizeAdvisorName(advisorMatch?.[1]);
    parsed.push({
      note: body,
      severity,
      ...(advisor === undefined ? {} : { advisor }),
    });
  }
  if (parsed.length > 0) return parsed;
  const stripped = raw.replace(/<\/?advisory\b[^>]*>/gi, "").trim();
  return stripped.length > 0 ? [{ note: stripped, severity: "note" }] : [];
}

function parseNotesFromDetails(details: unknown): ReadonlyArray<OrchestrationV2AdvisoryNote> {
  if (typeof details !== "object" || details === null || !("notes" in details)) {
    return [];
  }
  const rawNotes = (details as { readonly notes?: unknown }).notes;
  if (!Array.isArray(rawNotes)) return [];
  const notes: Array<OrchestrationV2AdvisoryNote> = [];
  for (const item of rawNotes) {
    if (typeof item !== "object" || item === null || !("note" in item)) continue;
    const rawNote = (item as { readonly note?: unknown }).note;
    if (typeof rawNote !== "string") continue;
    const note = rawNote.trim();
    if (note.length === 0) continue;
    const severity = normalizeSeverity((item as { readonly severity?: unknown }).severity);
    const advisor = normalizeAdvisorName((item as { readonly advisor?: unknown }).advisor);
    notes.push({
      note,
      severity,
      ...(advisor === undefined ? {} : { advisor }),
    });
  }
  return notes;
}

function advisoryTitle(notes: ReadonlyArray<OrchestrationV2AdvisoryNote>): string {
  if (notes.length === 1) {
    const severity = notes[0]!.severity ?? "note";
    return `Advisor · ${SEVERITY_LABEL[severity]}`;
  }
  const parts: Array<string> = [];
  for (const severity of SEVERITY_ORDER) {
    const count = notes.filter((entry) => (entry.severity ?? "note") === severity).length;
    if (count === 0) continue;
    parts.push(`${count} ${severity}${count === 1 ? "" : "s"}`);
  }
  return parts.length > 0 ? `Advisor · ${parts.join(" · ")}` : "Advisor";
}

function advisoryPlainMessage(notes: ReadonlyArray<OrchestrationV2AdvisoryNote>): string {
  if (notes.length === 1) {
    const only = notes[0]!;
    return only.advisor ? `[${only.advisor}] ${only.note}` : only.note;
  }
  return notes
    .map((entry) => {
      const severity = entry.severity ?? "note";
      const source = entry.advisor ? `[${entry.advisor}] ` : "";
      return `[${severity}] ${source}${entry.note}`;
    })
    .join("\n\n");
}

function backgroundJobStatus(status: string): OrchestrationV2BackgroundJob["status"] {
  switch (status) {
    case "completed":
    case "complete":
    case "ok":
      return "completed";
    case "cancelled":
    case "canceled":
    case "aborted":
      return "cancelled";
    default:
      return "failed";
  }
}

function backgroundOutput(content: unknown): {
  readonly output?: string;
  readonly outputTruncated?: boolean;
} {
  const text = extractTextContent(content)
    .replace(/^\s*<system-notice>\s*\n?/, "")
    .replace(/\n?\s*<\/system-notice>\s*$/, "")
    .replace(/^Background job .+ has (?:completed|failed)\b[^\r\n]*(?:\r?\n|$)/gm, "")
    .replace(/^Resume your work using the result below\.[ \t]*(?:\r?\n|$)/gm, "")
    .replace(/<\/?(?:task-result|output|preview)\b[^>]*>/g, "")
    .replace(/^.+ is now idle\s*[—-]\s*message it via [^\r\n]*(?:\r?\n|$)/gm, "")
    .trim();
  if (text.length === 0) return {};
  if (text.length <= MAX_OUTPUT_LENGTH) return { output: text };
  let end = text.lastIndexOf("\n", MAX_OUTPUT_LENGTH);
  if (end <= 0) end = MAX_OUTPUT_LENGTH;
  const lastCodeUnit = text.charCodeAt(end - 1);
  if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) end -= 1;
  return { output: text.slice(0, end).trimEnd(), outputTruncated: true };
}

function parseNoticeContent(
  customType: string,
  details: unknown,
  content: unknown,
): NoticeContent | null {
  switch (customType) {
    case "advisor": {
      const detailNotes = parseNotesFromDetails(details);
      const notes = detailNotes.length > 0 ? detailNotes : parseNotesFromContent(content);
      if (notes.length === 0) return null;
      return {
        card: { kind: "advisory", notes },
        level: "info",
        title: advisoryTitle(notes),
        message: advisoryPlainMessage(notes),
      };
    }
    case "async-result": {
      if (!isAsyncResultDetails(details) || details.jobs.length === 0) return null;
      const jobs = details.jobs.map((job) => ({
        id: job.jobId,
        jobType: job.type,
        status: backgroundJobStatus(job.status),
        label: job.label,
        ...(job.durationMs === undefined ? {} : { durationMs: job.durationMs }),
        ...(job.intent == null ? {} : { intent: job.intent }),
        ...(job.agentId === undefined ? {} : { agent: job.agentId }),
        ...(job.exitCode == null ? {} : { exitCode: job.exitCode }),
      }));
      const failed = jobs.some((job) => job.status === "failed");
      return {
        card: { kind: "background_jobs", jobs, ...backgroundOutput(content) },
        level: failed ? "warning" : "info",
        title:
          jobs.length === 1
            ? `Background job ${failed ? "failed" : "finished"}`
            : `${jobs.length} background jobs finished`,
        message: jobs.map((job) => `${job.label}: ${job.status}`).join("\n"),
      };
    }
    case "async-notify": {
      if (!isAsyncNotifyDetails(details) || details.reports.length === 0) return null;
      const reports = details.reports.map(
        (report) =>
          ({
            id: report.id,
            jobType: report.type,
            ...(report.pattern === undefined ? {} : { pattern: report.pattern }),
            lines: report.lines,
            omitted: report.omitted,
            state: report.running ? "running" : report.stopped ? "stopped" : "ended",
          }) as const,
      );
      return {
        card: { kind: "job_output", reports },
        level: "info",
        title: "Background job output",
        message: reports.map((report) => `${report.id}: ${report.lines.join("\n")}`).join("\n\n"),
      };
    }
    case "irc:incoming": {
      if (!isIncomingDetails(details)) return null;
      return {
        card: {
          kind: "agent_message",
          channel: "direct",
          from: details.from,
          body: details.message,
          ...(details.broadcast === true ? { broadcast: true } : {}),
        },
        level: "info",
        title: `Message from ${details.from}`,
        message: details.message,
      };
    }
    case "irc:relay": {
      if (!isRelayDetails(details)) return null;
      const from = details.fromLabel ?? details.from;
      return {
        card: { kind: "agent_message", channel: "relay", from, to: details.to, body: details.body },
        level: "info",
        title: `${from} → ${details.to}`,
        message: details.body,
      };
    }
    case "irc:workpool": {
      if (!isWorkpoolDetails(details)) return null;
      const from = `pool:${details.pool}`;
      return {
        card: { kind: "agent_message", channel: "pool", from, to: details.to, body: details.body },
        level: "info",
        title: `${from} → ${details.to}`,
        message: details.body,
      };
    }
    case "collab-prompt": {
      if (!isCollabDetails(details)) return null;
      const body = extractTextContent(content).trim();
      if (body.length === 0) return null;
      return {
        card: { kind: "agent_message", channel: "collab", from: details.from, body },
        level: "info",
        title: `Collaborator ${details.from}`,
        message: body,
      };
    }
    case "launch-completion": {
      if (!isLaunchCompletionDetails(details) || details.daemons.length === 0) return null;
      const processes = details.daemons.flatMap((daemon) => {
        const name = daemon.name ?? daemon.key ?? daemon.label;
        if (name === undefined) return [];
        return [
          {
            name,
            state: daemon.state === "exited" ? "exited" : "failed",
            ...(daemon.exitCode == null ? {} : { exitCode: daemon.exitCode }),
            restartCount: daemon.restartCount ?? 0,
          } as const,
        ];
      });
      if (processes.length === 0) return null;
      const failed = processes.some(
        (process) => process.state === "failed" || (process.exitCode ?? 0) !== 0,
      );
      return {
        card: { kind: "process_exits", processes },
        level: failed ? "warning" : "info",
        title: processes.length === 1 ? "Process stopped" : `${processes.length} processes stopped`,
        message: processes
          .map(
            (process) =>
              `${process.name}: ${process.state}${process.exitCode === undefined ? "" : ` (exit ${process.exitCode})`}`,
          )
          .join("\n"),
      };
    }
    case "lsp-late-diagnostic": {
      if (!isLateDiagnosticDetails(details) || details.files.length === 0) return null;
      return {
        card: { kind: "late_diagnostics", files: details.files },
        level: details.files.some((file) => file.errored) ? "warning" : "info",
        title: "Late diagnostics",
        message: details.files
          .map((file) => `${file.path}: ${file.summary}\n${file.messages.join("\n")}`)
          .join("\n\n"),
      };
    }
    case "skill-prompt": {
      if (!isSkillPromptDetails(details)) return null;
      return {
        card: {
          kind: "skill_loaded",
          name: details.name,
          ...(details.path === undefined ? {} : { path: details.path }),
        },
        level: "info",
        title: `Loaded ${details.name} skill`,
        message: details.path === undefined ? details.name : `${details.name}\n${details.path}`,
      };
    }
    default:
      return null;
  }
}

export function parseOmpSessionNoticeLine(
  line: string,
  fallbackIdPrefix?: string,
): AcpExternalNotice | null {
  const trimmed = line.trim();
  if (trimmed.length === 0 || !trimmed.includes('"custom_message"')) return null;
  let entry: unknown;
  try {
    entry = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isSessionNoticeEntry(entry) || entry.display === false) return null;
  const notice = parseNoticeContent(entry.customType, entry.details, entry.content);
  if (notice === null) return null;
  const fallbackText =
    notice.card.kind === "advisory" ? notice.card.notes[0]!.note : notice.message;
  const id =
    typeof entry.id === "string" && entry.id.trim().length > 0
      ? entry.id.trim()
      : `${fallbackIdPrefix ?? "entry"}:${fallbackText.slice(0, 48)}`;
  const createdAt =
    typeof entry.timestamp === "string"
      ? Option.getOrUndefined(DateTime.make(entry.timestamp))
      : undefined;
  return {
    id,
    ...notice,
    ...(createdAt === undefined ? {} : { createdAt }),
  };
}

/**
 * Resolves OMP's sessions root directory using the same precedence as `omp`:
 * `PI_CODING_AGENT_DIR`, then `XDG_DATA_HOME/omp` (when present), else `<configRoot>/agent/sessions`.
 */
export function resolveOmpSessionsDir(
  env: NodeJS.ProcessEnv,
  homeDir: string = env.HOME?.trim() || NodeOS.homedir(),
): string {
  const explicitAgentDir = env.PI_CODING_AGENT_DIR?.trim();
  if (explicitAgentDir) {
    return NodePath.join(NodePath.resolve(explicitAgentDir), "sessions");
  }
  const xdgDataHome = env.XDG_DATA_HOME?.trim();
  if (xdgDataHome) {
    const xdgOmpDir = NodePath.join(xdgDataHome, "omp");
    try {
      if (NodeFS.existsSync(xdgOmpDir)) {
        return NodePath.join(xdgOmpDir, "sessions");
      }
    } catch {
      // Fall through to default config root.
    }
  }
  const configRoot = env.PI_CONFIG_DIR?.trim() || NodePath.join(homeDir, ".omp");
  return NodePath.join(configRoot, "agent", "sessions");
}

function candidateSessionDirs(
  sessionsDir: string,
  cwd: string,
  homeDir: string,
): ReadonlyArray<string> {
  const resolved = NodePath.resolve(cwd);
  const normalizedHome = NodePath.resolve(homeDir);
  const candidates = new Set<string>();
  const homePrefix = normalizedHome.endsWith(NodePath.sep)
    ? normalizedHome
    : `${normalizedHome}${NodePath.sep}`;
  if (resolved === normalizedHome) {
    candidates.add(NodePath.join(sessionsDir, "-"));
  } else if (resolved.startsWith(homePrefix)) {
    const rel = resolved.slice(homePrefix.length).replace(/[/\\:]/g, "-");
    candidates.add(NodePath.join(sessionsDir, `-${rel}`));
  }
  const absEncoded = `--${resolved.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  candidates.add(NodePath.join(sessionsDir, absEncoded));
  return [...candidates];
}

async function findSessionFileInDir(dir: string, sessionId: string): Promise<string | null> {
  let entries: ReadonlyArray<string>;
  try {
    entries = await NodeFSP.readdir(dir);
  } catch {
    return null;
  }
  const suffix = `_${sessionId}.jsonl`;
  const exact = `${sessionId}.jsonl`;
  const match = entries.find((name) => name.endsWith(suffix) || name === exact);
  return match === undefined ? null : NodePath.join(dir, match);
}

/**
 * Locates the JSONL file OMP writes for `sessionId`, checking the predicted cwd
 * directory first and falling back to scanning `sessionsDir` for symlinks or hashed dirs.
 */
export async function findOmpSessionFile(
  sessionsDir: string,
  sessionId: string,
  cwd: string,
  homeDir: string = NodeOS.homedir(),
): Promise<string | null> {
  for (const dir of candidateSessionDirs(sessionsDir, cwd, homeDir)) {
    const match = await findSessionFileInDir(dir, sessionId);
    if (match !== null) return match;
  }
  let subdirs: ReadonlyArray<NodeFS.Dirent>;
  try {
    subdirs = await NodeFSP.readdir(sessionsDir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const dirent of subdirs) {
    if (!dirent.isDirectory()) continue;
    const match = await findSessionFileInDir(NodePath.join(sessionsDir, dirent.name), sessionId);
    if (match !== null) return match;
  }
  return null;
}

interface ReaderState {
  filePath: string | null;
  byteOffset: number;
  partialLine: string;
  readonly seenIds: Set<string>;
  lineCount: number;
}

async function readAppendedBytes(
  filePath: string,
  offset: number,
  length: number,
): Promise<string> {
  const handle = await NodeFSP.open(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(length);
    let totalRead = 0;
    while (totalRead < length) {
      const { bytesRead } = await handle.read(
        buffer,
        totalRead,
        length - totalRead,
        offset + totalRead,
      );
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
    return buffer.subarray(0, totalRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

async function readNewSessionNotices(
  state: ReaderState,
  sessionsDir: string,
  sessionId: string,
  cwd: string,
  homeDir: string,
): Promise<ReadonlyArray<AcpExternalNotice>> {
  if (state.filePath === null) {
    state.filePath = await findOmpSessionFile(sessionsDir, sessionId, cwd, homeDir);
    if (state.filePath === null) return [];
  }
  let stat: NodeFS.Stats;
  try {
    stat = await NodeFSP.stat(state.filePath);
  } catch {
    state.filePath = null;
    return [];
  }
  if (stat.size < state.byteOffset) {
    // OMP rewrote the file (e.g. title update or compaction); re-scan and dedupe via seenIds.
    state.byteOffset = 0;
    state.partialLine = "";
    state.lineCount = 0;
  }
  if (stat.size === state.byteOffset) return [];
  const chunk = await readAppendedBytes(
    state.filePath,
    state.byteOffset,
    stat.size - state.byteOffset,
  );
  state.byteOffset = stat.size;
  const combined = state.partialLine + chunk;
  const lines = combined.split("\n");
  state.partialLine = lines.pop() ?? "";
  const notices: Array<AcpExternalNotice> = [];
  for (const line of lines) {
    state.lineCount += 1;
    const notice = parseOmpSessionNoticeLine(line, `line:${state.lineCount}`);
    if (notice === null || state.seenIds.has(notice.id)) continue;
    state.seenIds.add(notice.id);
    notices.push(notice);
  }
  return notices;
}

export interface WatchOmpSessionNoticesOptions {
  readonly sessionId: string;
  readonly cwd: string;
  readonly mode: "new" | "existing";
  readonly sessionsDir: string;
  readonly homeDir?: string;
  readonly pollIntervalMs?: number;
  readonly onReady?: () => Effect.Effect<void>;
  readonly emit: (notice: AcpExternalNotice) => Effect.Effect<void>;
}

/**
 * Tails OMP's session JSONL file for visible `custom_message` cards and emits each new one.
 * Uses `fs.watch` once the session file exists plus a fallback poll so atomic rewrites are
 * never missed; exits cleanly when its Scope closes.
 */
export const watchOmpSessionNotices = Effect.fn("OmpSessionNotices.watch")(function* (
  options: WatchOmpSessionNoticesOptions,
) {
  const homeDir = options.homeDir ?? NodeOS.homedir();
  const pollMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const state: ReaderState = {
    filePath: null,
    byteOffset: 0,
    partialLine: "",
    seenIds: new Set<string>(),
    lineCount: 0,
  };

  const readNotices = Effect.promise(() =>
    readNewSessionNotices(
      state,
      options.sessionsDir,
      options.sessionId,
      options.cwd,
      homeDir,
    ).catch((): ReadonlyArray<AcpExternalNotice> => []),
  );

  if (options.mode === "existing") {
    // Seed seenIds and byteOffset from prior turns so loading or forking never replays old cards.
    yield* readNotices;
  }
  yield* options.onReady?.() ?? Effect.void;

  let watcher: NodeFS.FSWatcher | null = null;
  let watchedPath: string | null = null;
  let wakeup = yield* Deferred.make<void>();

  const signalWakeup = () => {
    Deferred.doneUnsafe(wakeup, Effect.void);
  };

  const closeWatcher = () => {
    if (watcher !== null) {
      try {
        watcher.close();
      } catch {
        // Ignore close races during teardown.
      }
      watcher = null;
      watchedPath = null;
    }
  };

  yield* Scope.addFinalizer(yield* Effect.scope, Effect.sync(closeWatcher));

  const ensureWatcher = () => {
    const targetPath = state.filePath;
    if (targetPath === watchedPath) return;
    closeWatcher();
    if (targetPath === null) return;
    try {
      watcher = NodeFS.watch(targetPath, () => {
        signalWakeup();
      });
      watcher.on("error", () => {
        closeWatcher();
      });
      watchedPath = targetPath;
    } catch {
      closeWatcher();
    }
  };

  while (true) {
    const notices = yield* readNotices;
    for (const notice of notices) {
      yield* options.emit(notice);
    }
    ensureWatcher();
    const currentWakeup = wakeup;
    yield* Deferred.await(currentWakeup).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(pollMs),
        orElse: () => Effect.void,
      }),
    );
    if (yield* Deferred.isDone(currentWakeup)) {
      wakeup = yield* Deferred.make<void>();
    }
  }
});
