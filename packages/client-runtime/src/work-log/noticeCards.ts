import type {
  OrchestrationV2AdvisoryCard,
  OrchestrationV2AdvisoryNote,
  OrchestrationV2AdvisorySeverity,
  OrchestrationV2AgentMessageCard,
  OrchestrationV2BackgroundJobStatus,
  OrchestrationV2BackgroundJobsCard,
  OrchestrationV2JobOutputReport,
  OrchestrationV2LateDiagnosticsCard,
  OrchestrationV2ProcessExit,
} from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { mFallback, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

/** How a card's state reads: `neutral` for news, `positive` for success, `caution`/`critical` for trouble. */
export type NoticeCardTone = "neutral" | "positive" | "caution" | "critical";

/** Cards with more entries than this start collapsed to their first few. */
export const NOTICE_CARD_COLLAPSE_THRESHOLD = 3;

const ADVISORY_SEVERITY_ORDER: ReadonlyArray<OrchestrationV2AdvisorySeverity> = [
  "blocker",
  "concern",
  "nit",
  "note",
];

export function advisorySeverityLabel(
  severity: OrchestrationV2AdvisorySeverity,
  resolve: M = mFallback,
): string {
  switch (severity) {
    case "blocker":
      return resolve(msg({ context: "advisory severity, blocking issue" })`Blocker`);
    case "concern":
      return resolve(msg({ context: "advisory severity, warning or concern" })`Concern`);
    case "nit":
      return resolve(msg({ context: "advisory severity, minor suggestion" })`Nit`);
    case "note":
      return resolve(msg({ context: "advisory severity, informational note" })`Note`);
  }
}

function advisorySeverityCountLabel(
  severity: OrchestrationV2AdvisorySeverity,
  count: number,
  resolve: M,
): string {
  switch (severity) {
    case "blocker":
      return resolve(
        msg`${plural(
          { count },
          { one: part`${{ count }} blocker`, other: part`${{ count }} blockers` },
        )}`,
      );
    case "concern":
      return resolve(
        msg`${plural(
          { count },
          { one: part`${{ count }} concern`, other: part`${{ count }} concerns` },
        )}`,
      );
    case "nit":
      return resolve(
        msg`${plural({ count }, { one: part`${{ count }} nit`, other: part`${{ count }} nits` })}`,
      );
    case "note":
      return resolve(
        msg`${plural(
          { count },
          { one: part`${{ count }} note`, other: part`${{ count }} notes` },
        )}`,
      );
  }
}

export interface AdvisorySummary {
  readonly severity: OrchestrationV2AdvisorySeverity;
  readonly headingParts: ReadonlyArray<{
    readonly severity: OrchestrationV2AdvisorySeverity;
    readonly label: string;
  }>;
  readonly sourceLabel: string;
  readonly showPerNoteAdvisor: boolean;
  readonly notes: ReadonlyArray<
    OrchestrationV2AdvisoryNote & {
      readonly key: string;
      readonly severity: OrchestrationV2AdvisorySeverity;
    }
  >;
}

export function summarizeAdvisory(
  advisory: OrchestrationV2AdvisoryCard,
  resolve: M = mFallback,
): AdvisorySummary {
  const seenKeys = new Map<string, number>();
  const notes = advisory.notes.map((entry) => {
    const severity = entry.severity ?? ("note" as const);
    const baseKey = `${severity}:${entry.advisor ?? ""}:${entry.note}`;
    const occurrence = (seenKeys.get(baseKey) ?? 0) + 1;
    seenKeys.set(baseKey, occurrence);
    return {
      ...entry,
      key: occurrence === 1 ? baseKey : `${baseKey}#${occurrence}`,
      severity,
    };
  });
  const severity =
    ADVISORY_SEVERITY_ORDER.find((candidate) =>
      notes.some((entry) => entry.severity === candidate),
    ) ?? "note";
  const headingParts =
    notes.length === 1
      ? [{ severity, label: advisorySeverityLabel(severity, resolve) }]
      : ADVISORY_SEVERITY_ORDER.flatMap((candidate) => {
          const count = notes.filter((entry) => entry.severity === candidate).length;
          return count === 0
            ? []
            : [
                {
                  severity: candidate,
                  label: advisorySeverityCountLabel(candidate, count, resolve),
                },
              ];
        });
  const advisorNames = new Set(
    notes.map((entry) => {
      const trimmed = entry.advisor?.trim();
      return trimmed && trimmed !== "default" ? trimmed : undefined;
    }),
  );
  const [singleAdvisor] = advisorNames;
  const sourceLabel =
    advisorNames.size === 1 && singleAdvisor !== undefined
      ? singleAdvisor
      : resolve(msg({ context: "label for the passive review advisor" })`Advisor`);
  return {
    severity,
    headingParts,
    sourceLabel,
    showPerNoteAdvisor: advisorNames.size > 1,
    notes,
  };
}

function backgroundJobStatusTone(status: OrchestrationV2BackgroundJobStatus): NoticeCardTone {
  switch (status) {
    case "completed":
      return "positive";
    case "failed":
      return "critical";
    case "cancelled":
      return "neutral";
  }
}

function backgroundJobStatusLabel(
  status: OrchestrationV2BackgroundJobStatus,
  resolve: M = mFallback,
): string {
  switch (status) {
    case "completed":
      return resolve(msg({ context: "background job status" })`Completed`);
    case "failed":
      return resolve(msg({ context: "background job status" })`Failed`);
    case "cancelled":
      return resolve(msg({ context: "background job status" })`Cancelled`);
  }
}

export interface BackgroundJobsSummary {
  readonly title: string;
  readonly tone: NoticeCardTone;
  readonly jobs: ReadonlyArray<{
    readonly id: string;
    /** The agent's name for a task, else the command or label the job ran. */
    readonly label: string;
    /** A task's intent or a command's purpose, when the harness gave one. */
    readonly detail: string | undefined;
    readonly isTask: boolean;
    readonly statusLabel: string;
    readonly tone: NoticeCardTone;
    /** Duration, plus a nonzero exit code, joined for a trailing meta line. */
    readonly meta: string | undefined;
  }>;
}

export function summarizeBackgroundJobs(
  card: OrchestrationV2BackgroundJobsCard,
  resolve: M = mFallback,
): BackgroundJobsSummary {
  const failed = card.jobs.filter((job) => job.status === "failed").length;
  const count = card.jobs.length;
  const title =
    count === 1
      ? failed === 1
        ? resolve(msg`Background job failed`)
        : card.jobs[0]!.status === "cancelled"
          ? resolve(msg`Background job cancelled`)
          : resolve(msg`Background job finished`)
      : failed === count
        ? resolve(msg`${{ count }} background jobs failed`)
        : failed > 0
          ? resolve(msg`${{ failed }} of ${{ count }} background jobs failed`)
          : resolve(msg`${{ count }} background jobs finished`);
  return {
    title,
    tone:
      failed > 0
        ? "critical"
        : card.jobs.every((job) => job.status === "completed")
          ? "positive"
          : "neutral",
    jobs: card.jobs.map((job) => {
      const isTask = job.jobType === "task";
      const label = isTask ? (job.agent ?? job.id) : job.label;
      const detail = isTask ? (job.intent ?? job.label) : job.intent;
      const metaParts = [
        job.durationMs === undefined ? undefined : formatDuration(job.durationMs, resolve),
        job.exitCode === undefined || job.exitCode === 0
          ? undefined
          : resolve(msg`exit ${{ code: job.exitCode }}`),
      ].filter((value) => value !== undefined);
      return {
        id: job.id,
        label,
        detail: detail === label ? undefined : detail,
        isTask,
        statusLabel: backgroundJobStatusLabel(job.status, resolve),
        tone: backgroundJobStatusTone(job.status),
        meta: metaParts.length > 0 ? metaParts.join(" · ") : undefined,
      };
    }),
  };
}

export function jobOutputStateLabel(
  state: OrchestrationV2JobOutputReport["state"],
  resolve: M = mFallback,
): string {
  switch (state) {
    case "running":
      return resolve(msg({ context: "background job state" })`Still running`);
    case "ended":
      return resolve(msg({ context: "background job state" })`Ended`);
    case "stopped":
      return resolve(msg({ context: "background job state" })`Stopped`);
  }
}

export function jobOutputTitle(reportCount: number, resolve: M = mFallback): string {
  return reportCount === 1
    ? resolve(msg`Job output matched`)
    : resolve(msg`${{ count: reportCount }} jobs matched their watch`);
}

export function jobOutputOmittedLabel(omitted: number, resolve: M = mFallback): string {
  return resolve(
    msg`${plural(
      { count: omitted },
      {
        one: part`${{ count: omitted }} more line`,
        other: part`${{ count: omitted }} more lines`,
      },
    )}`,
  );
}

export interface AgentMessageSummary {
  readonly title: string;
  readonly from: string;
  readonly to: string | undefined;
}

/** `pool:<name>` senders name the pool, not an agent. */
function displayAgentName(name: string): string {
  return name.startsWith("pool:") ? name.slice("pool:".length) : name;
}

export function summarizeAgentMessage(
  card: OrchestrationV2AgentMessageCard,
  resolve: M = mFallback,
): AgentMessageSummary {
  const from = displayAgentName(card.from);
  const to = card.to === undefined ? undefined : displayAgentName(card.to);
  switch (card.channel) {
    case "direct":
      return {
        title: card.broadcast
          ? resolve(msg`Broadcast from ${{ from }}`)
          : resolve(msg`Message from ${{ from }}`),
        from,
        to,
      };
    case "relay":
      return { title: resolve(msg`${{ from }} to ${{ to: to ?? "" }}`), from, to };
    case "pool":
      return { title: resolve(msg`Pool ${{ pool: from }}`), from, to };
    case "collab":
      return { title: resolve(msg`Collaborator ${{ from }}`), from, to };
  }
}

export function processExitTone(process: OrchestrationV2ProcessExit): NoticeCardTone {
  return process.state === "failed" || (process.exitCode ?? 0) !== 0 ? "critical" : "neutral";
}

export function processExitLabel(
  process: OrchestrationV2ProcessExit,
  resolve: M = mFallback,
): string {
  if (process.state === "failed") {
    return process.exitCode === undefined
      ? resolve(msg`Failed`)
      : resolve(msg`Failed with exit code ${{ code: process.exitCode }}`);
  }
  return process.exitCode === undefined
    ? resolve(msg`Exited`)
    : resolve(msg`Exited with code ${{ code: process.exitCode }}`);
}

export function processExitsTitle(count: number, resolve: M = mFallback): string {
  return count === 1 ? resolve(msg`Process stopped`) : resolve(msg`${{ count }} processes stopped`);
}

export interface LateDiagnosticsSummary {
  readonly title: string;
  readonly tone: NoticeCardTone;
  readonly files: ReadonlyArray<{
    readonly key: string;
    readonly path: string;
    readonly summary: string;
    readonly tone: NoticeCardTone;
    readonly messages: ReadonlyArray<{
      readonly key: string;
      /** `path:line:col` with the file's own path dropped. */
      readonly location: string | undefined;
      readonly severity: "error" | "warning" | "info";
      readonly text: string;
    }>;
  }>;
}

/** React keys for entries that can repeat: each entry's own key, then `#2`, `#3` for repeats. */
export function withOccurrenceKeys<Entry>(
  entries: ReadonlyArray<Entry>,
  keyOf: (entry: Entry) => string,
): ReadonlyArray<{ readonly key: string; readonly entry: Entry }> {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const base = keyOf(entry);
    const occurrence = (seen.get(base) ?? 0) + 1;
    seen.set(base, occurrence);
    return { key: occurrence === 1 ? base : `${base}#${occurrence}`, entry };
  });
}

const DIAGNOSTIC_LINE = /^(.*?):(\d+):(\d+)\s+\[(error|warning|info|hint)\]\s*(.*)$/;

export function summarizeLateDiagnostics(
  card: OrchestrationV2LateDiagnosticsCard,
  resolve: M = mFallback,
): LateDiagnosticsSummary {
  const errored = card.files.some((file) => file.errored);
  return {
    title: resolve(msg`Late diagnostics`),
    tone: errored ? "critical" : "caution",
    files: withOccurrenceKeys(card.files, (file) => file.path).map(({ key, entry: file }) => ({
      key,
      path: file.path,
      summary: file.summary,
      tone: file.errored ? "critical" : "caution",
      messages: withOccurrenceKeys(file.messages, (line) => line).map(
        ({ key: lineKey, entry: line }) => {
          const match = DIAGNOSTIC_LINE.exec(line);
          if (match === null)
            return { key: lineKey, location: undefined, severity: "info" as const, text: line };
          const [, , lineNumber, column, rawSeverity, text] = match;
          return {
            key: lineKey,
            location: `${lineNumber}:${column}`,
            severity:
              rawSeverity === "error" ? "error" : rawSeverity === "warning" ? "warning" : "info",
            text: text ?? "",
          };
        },
      ),
    })),
  };
}

export function skillLoadedTitle(name: string, resolve: M = mFallback): string {
  return resolve(msg`Loaded skill ${{ name }}`);
}

export function processRestartCountLabel(count: number, resolve: M = mFallback): string {
  return resolve(
    msg`${plural(
      { count },
      { one: part`restarted ${{ count }} time`, other: part`restarted ${{ count }} times` },
    )}`,
  );
}
