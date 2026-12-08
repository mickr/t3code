// @effect-diagnostics nodeBuiltinImport:off

import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type {
  OrchestrationV2Advisory,
  OrchestrationV2AdvisoryNote,
  OrchestrationV2AdvisorySeverity,
} from "@t3tools/contracts";
import type { AcpExternalNotice } from "@t3tools/provider-acp/server/adapter";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";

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

function highestSeverity(
  notes: ReadonlyArray<OrchestrationV2AdvisoryNote>,
): OrchestrationV2AdvisorySeverity {
  for (const severity of SEVERITY_ORDER) {
    if (notes.some((entry) => (entry.severity ?? "note") === severity)) {
      return severity;
    }
  }
  return "note";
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

function advisoryNoticeLevel(
  severity: OrchestrationV2AdvisorySeverity,
): AcpExternalNotice["level"] {
  if (severity === "blocker") return "error";
  if (severity === "concern") return "warning";
  return "info";
}

/**
 * Parses one JSONL line from an OMP session file into an external advisory notice.
 * Returns `null` for non-advisor entries, hidden entries, or malformed JSON.
 */
export function parseOmpAdvisorLine(
  line: string,
  fallbackIdPrefix?: string,
): AcpExternalNotice | null {
  const trimmed = line.trim();
  if (trimmed.length === 0 || !trimmed.includes('"advisor"')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const entry = parsed as {
    readonly type?: unknown;
    readonly customType?: unknown;
    readonly display?: unknown;
    readonly content?: unknown;
    readonly details?: unknown;
    readonly id?: unknown;
    readonly timestamp?: unknown;
  };
  if (entry.type !== "custom_message" || entry.customType !== "advisor") return null;
  if (entry.display === false) return null;
  const detailNotes = parseNotesFromDetails(entry.details);
  const notes = detailNotes.length > 0 ? detailNotes : parseNotesFromContent(entry.content);
  if (notes.length === 0) return null;
  const advisory: OrchestrationV2Advisory = { notes };
  const topSeverity = highestSeverity(notes);
  const id =
    typeof entry.id === "string" && entry.id.trim().length > 0
      ? entry.id.trim()
      : `${fallbackIdPrefix ?? "entry"}:${notes[0]!.note.slice(0, 48)}`;
  const createdAt =
    typeof entry.timestamp === "string"
      ? Option.getOrUndefined(DateTime.make(entry.timestamp))
      : undefined;
  return {
    id,
    level: advisoryNoticeLevel(topSeverity),
    title: advisoryTitle(notes),
    message: advisoryPlainMessage(notes),
    advisory,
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

async function readNewAdvisorNotices(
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
    const notice = parseOmpAdvisorLine(line, `line:${state.lineCount}`);
    if (notice === null || state.seenIds.has(notice.id)) continue;
    state.seenIds.add(notice.id);
    notices.push(notice);
  }
  return notices;
}

export interface WatchOmpAdvisorNoticesOptions {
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
 * Tails OMP's session JSONL file for `custom_message` advisor cards and emits each new one.
 * Uses `fs.watch` once the session file exists plus a fallback poll so atomic rewrites are
 * never missed; exits cleanly when its Scope closes.
 */
export const watchOmpAdvisorNotices = Effect.fn("OmpAdvisorTranscript.watch")(function* (
  options: WatchOmpAdvisorNoticesOptions,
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
    readNewAdvisorNotices(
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
