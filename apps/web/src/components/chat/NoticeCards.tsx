import {
  NOTICE_CARD_COLLAPSE_THRESHOLD,
  advisorySeverityLabel,
  jobOutputOmittedLabel,
  jobOutputStateLabel,
  jobOutputTitle,
  processExitLabel,
  processExitTone,
  processExitsTitle,
  processRestartCountLabel,
  skillLoadedTitle,
  summarizeAdvisory,
  summarizeAgentMessage,
  summarizeBackgroundJobs,
  summarizeLateDiagnostics,
  withOccurrenceKeys,
  type LateDiagnosticsSummary,
  type NoticeCardTone,
} from "@t3tools/client-runtime/work-log/notice-cards";
import type {
  OrchestrationV2NoticeCard,
  OrchestrationV2AdvisorySeverity,
} from "@t3tools/contracts";
import { useSyncLayout } from "@legendapp/list/react";
import { part, plural, useGT, useMessages } from "gt-react";
import {
  BookOpenIcon,
  BotIcon,
  EyeIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  PowerIcon,
  StethoscopeIcon,
  TerminalIcon,
} from "lucide-react";
import { use, useState, type ReactNode } from "react";

import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import { cn } from "~/lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { InlineButton } from "../ui/button";
import { MESSAGE_HEADING_LEVEL, TimelineRowTimestamp } from "./TimelineRowParts";
import { TimelineRowCtx } from "./timelineRowContext";
import { WorkLogRow } from "./WorkLog";

type NoticeProps<Kind extends OrchestrationV2NoticeCard["kind"]> = {
  readonly card: Extract<OrchestrationV2NoticeCard, { kind: Kind }>;
  readonly createdAt: string;
  readonly visibility?: string | undefined;
};

const toneDotClassName = {
  positive: "bg-success",
  critical: "bg-destructive",
  caution: "bg-warning",
  neutral: "bg-muted-foreground/50",
} satisfies Record<NoticeCardTone, string>;

const toneTextClassName = {
  positive: "text-success-foreground",
  critical: "text-destructive",
  caution: "text-warning-foreground",
  neutral: "text-muted-foreground",
} satisfies Record<NoticeCardTone, string>;

function ToneDot({ tone }: { readonly tone: NoticeCardTone }) {
  return (
    <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", toneDotClassName[tone])} />
  );
}

function AdvisorySeverityDot({ severity }: { readonly severity: OrchestrationV2AdvisorySeverity }) {
  return (
    <ToneDot
      tone={severity === "blocker" ? "critical" : severity === "concern" ? "caution" : "neutral"}
    />
  );
}

function NoticeCardShell({
  kind,
  icon,
  title,
  meta,
  createdAt,
  visibility,
  children,
}: {
  readonly kind: OrchestrationV2NoticeCard["kind"];
  readonly icon: ReactNode;
  readonly title: string;
  readonly meta?: ReactNode;
  readonly createdAt: string;
  readonly visibility?: string | undefined;
  readonly children: ReactNode;
}) {
  const ctx = use(TimelineRowCtx);
  return (
    <div
      data-v2-item-type="system_notice"
      data-v2-item-visibility={visibility}
      data-notice-card={kind}
      className="group/row mb-1 flex min-w-0 flex-col gap-2 rounded-xl border border-border/60 bg-card px-3.5 py-3"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border/60 bg-background text-muted-foreground">
          {icon}
        </span>
        <span className="min-w-0 text-xs font-medium text-foreground">{title}</span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
          {meta}
        </div>
        <TimelineRowTimestamp createdAt={createdAt} timestampFormat={ctx.timestampFormat} />
      </div>
      {children}
    </div>
  );
}

function NoticeMarkdown({ text }: { readonly text: string }) {
  const ctx = use(TimelineRowCtx);
  return (
    <ChatMarkdown
      className="text-sm leading-relaxed text-foreground/90"
      text={text}
      cwd={ctx.markdownCwd}
      threadRef={ctx.threadRef ?? undefined}
      skills={ctx.skills}
      headingLevelOffset={MESSAGE_HEADING_LEVEL}
      onUseArtifactTemplate={ctx.onUseArtifactTemplate}
      onImageExpand={ctx.onImageExpand}
      lineBreaks
    />
  );
}

type NoticeDisclosure = {
  readonly expanded: boolean;
  readonly collapsible: boolean;
  readonly hiddenCount: number;
  readonly toggle: () => void;
};

function useNoticeDisclosure<Entry>(entries: readonly Entry[]) {
  const count = entries.length;
  const [expanded, setExpanded] = useState(false);
  const syncLayout = useSyncLayout();
  const collapsible = count > NOTICE_CARD_COLLAPSE_THRESHOLD;
  const visibleCount = collapsible && !expanded ? NOTICE_CARD_COLLAPSE_THRESHOLD : count;
  return {
    expanded,
    collapsible,
    visibleEntries: visibleCount < count ? entries.slice(0, visibleCount) : entries,
    hiddenCount: count - visibleCount,
    toggle: () => {
      setExpanded((current) => !current);
      syncLayout();
    },
  };
}

function NoticeListToggle({ disclosure }: { readonly disclosure: NoticeDisclosure }) {
  const gt = useGT();
  if (!disclosure.collapsible) return null;
  const count = disclosure.hiddenCount;
  return (
    <div className="pt-0.5 text-xs">
      <InlineButton
        type="button"
        tone="muted"
        aria-expanded={disclosure.expanded}
        onClick={disclosure.toggle}
      >
        {disclosure.expanded
          ? gt`Show fewer`
          : gt`Show ${plural({ count }, { one: part`${{ count }} more`, other: part`${{ count }} more` })}`}
      </InlineButton>
    </div>
  );
}

function AdvisoryCard({ card, ...props }: NoticeProps<"advisory">) {
  const m = useMessages();
  const summary = summarizeAdvisory(card, m);
  const disclosure = useNoticeDisclosure(summary.notes);
  if (summary.notes.length === 0) return null;
  const visibleNotes = disclosure.visibleEntries;
  return (
    <NoticeCardShell
      {...props}
      kind={card.kind}
      icon={<MessageSquareTextIcon aria-hidden className="size-3" />}
      title={summary.sourceLabel}
      meta={summary.headingParts.map((entry) => (
        <span key={entry.severity} className="inline-flex items-center gap-1.5">
          <AdvisorySeverityDot severity={entry.severity} />
          {entry.label}
        </span>
      ))}
    >
      {summary.notes.length === 1 ? (
        <NoticeMarkdown text={visibleNotes[0]!.note} />
      ) : (
        <div className="flex min-w-0 flex-col gap-2.5">
          {visibleNotes.map((entry, index) => {
            const advisorName =
              summary.showPerNoteAdvisor &&
              entry.advisor !== undefined &&
              entry.advisor !== "default"
                ? entry.advisor
                : null;
            return (
              <div
                key={entry.key}
                className={cn(
                  "flex min-w-0 items-start gap-2",
                  index > 0 && "border-t border-border/40 pt-2.5",
                )}
              >
                <span
                  className={cn(
                    "flex shrink-0 items-center",
                    advisorName !== null ? "h-4" : "h-[1.4375rem]",
                  )}
                >
                  <AdvisorySeverityDot severity={entry.severity} />
                  <span className="sr-only">{advisorySeverityLabel(entry.severity, m)}</span>
                </span>
                <div className="min-w-0 flex-1">
                  {advisorName !== null ? (
                    <span className="mb-0.5 block text-xs font-medium text-muted-foreground">
                      {advisorName}
                    </span>
                  ) : null}
                  <NoticeMarkdown text={entry.note} />
                </div>
              </div>
            );
          })}
        </div>
      )}
      <NoticeListToggle disclosure={disclosure} />
    </NoticeCardShell>
  );
}

function BackgroundJobsCard({ card, ...props }: NoticeProps<"background_jobs">) {
  const m = useMessages();
  const gt = useGT();
  const summary = summarizeBackgroundJobs(card, m);
  const disclosure = useNoticeDisclosure(summary.jobs);
  const [outputExpanded, setOutputExpanded] = useState(false);
  const syncLayout = useSyncLayout();
  const isTaskOutput = card.jobs.some((job) => job.jobType === "task");
  return (
    <NoticeCardShell
      {...props}
      kind={card.kind}
      title={summary.title}
      icon={
        isTaskOutput ? (
          <BotIcon aria-hidden className="size-3" />
        ) : (
          <TerminalIcon aria-hidden className="size-3" />
        )
      }
    >
      <div className="flex min-w-0 flex-col gap-2.5">
        {disclosure.visibleEntries.map((job) => (
          <div key={job.id} className="flex min-w-0 items-start gap-2">
            <span className="flex h-4 items-center">
              <ToneDot tone={job.tone} />
            </span>
            <div className="min-w-0 flex-1">
              <div
                className={cn(
                  "line-clamp-2 break-all text-xs text-foreground/90",
                  !job.isTask && "font-mono",
                )}
              >
                {job.label}
              </div>
              {job.detail ? (
                <div className="mt-0.5 text-xs text-muted-foreground">{job.detail}</div>
              ) : null}
            </div>
            <div className="shrink-0 text-right text-xs">
              <span className={toneTextClassName[job.tone]}>{job.statusLabel}</span>
              {job.meta ? <div className="mt-0.5 text-muted-foreground">{job.meta}</div> : null}
            </div>
          </div>
        ))}
      </div>
      <NoticeListToggle disclosure={disclosure} />
      {card.output ? (
        <>
          <div className="text-xs">
            <InlineButton
              type="button"
              tone="muted"
              aria-expanded={outputExpanded}
              onClick={() => {
                setOutputExpanded((current) => !current);
                syncLayout();
              }}
            >
              {outputExpanded ? gt`Hide output` : gt`Show output`}
            </InlineButton>
          </div>
          {outputExpanded ? (
            <div className="max-h-64 overflow-auto rounded-lg border border-border/40 bg-background/50 p-2.5">
              {isTaskOutput ? (
                <NoticeMarkdown text={card.output} />
              ) : (
                <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground/90">
                  {card.output}
                </pre>
              )}
            </div>
          ) : null}
        </>
      ) : null}
      {card.outputTruncated ? (
        <div className="text-xs text-muted-foreground">{gt`Output truncated`}</div>
      ) : null}
    </NoticeCardShell>
  );
}

function JobOutputCard({ card, ...props }: NoticeProps<"job_output">) {
  const m = useMessages();
  const disclosure = useNoticeDisclosure(card.reports);
  return (
    <NoticeCardShell
      {...props}
      kind={card.kind}
      title={jobOutputTitle(card.reports.length, m)}
      icon={<EyeIcon aria-hidden className="size-3" />}
    >
      <div className="flex min-w-0 flex-col gap-2.5">
        {disclosure.visibleEntries.map((report) => (
          <div key={report.id} className="min-w-0">
            <div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground">
              <ToneDot tone={report.state === "running" ? "positive" : "neutral"} />
              <span className="font-mono">{report.id}</span>
              <span>{jobOutputStateLabel(report.state, m)}</span>
              {report.pattern ? (
                <span className="truncate font-mono">/{report.pattern}/</span>
              ) : null}
            </div>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-background/50 px-2.5 py-2 font-mono text-xs leading-relaxed text-foreground/90">
              {report.lines.join("\n")}
            </pre>
            {report.omitted > 0 ? (
              <div className="mt-1 text-xs text-muted-foreground">
                {jobOutputOmittedLabel(report.omitted, m)}
              </div>
            ) : null}
          </div>
        ))}
      </div>
      <NoticeListToggle disclosure={disclosure} />
    </NoticeCardShell>
  );
}

function AgentMessageCard({ card, ...props }: NoticeProps<"agent_message">) {
  const m = useMessages();
  const gt = useGT();
  const summary = summarizeAgentMessage(card, m);
  const [expanded, setExpanded] = useState(false);
  const syncLayout = useSyncLayout();
  const collapsible = card.body.length > 480 || card.body.split("\n").length > 6;
  return (
    <NoticeCardShell
      {...props}
      kind={card.kind}
      title={summary.title}
      icon={<MessagesSquareIcon aria-hidden className="size-3" />}
    >
      <div className={cn("min-w-0", collapsible && !expanded && "line-clamp-6")}>
        <NoticeMarkdown text={card.body} />
      </div>
      {collapsible ? (
        <div className="text-xs">
          <InlineButton
            type="button"
            tone="muted"
            aria-expanded={expanded}
            onClick={() => {
              setExpanded((current) => !current);
              syncLayout();
            }}
          >
            {expanded ? gt`Show fewer` : gt`Show more`}
          </InlineButton>
        </div>
      ) : null}
    </NoticeCardShell>
  );
}

function ProcessExitsCard({ card, ...props }: NoticeProps<"process_exits">) {
  const m = useMessages();
  const disclosure = useNoticeDisclosure(
    withOccurrenceKeys(card.processes, (process) => process.name),
  );
  return (
    <NoticeCardShell
      {...props}
      kind={card.kind}
      title={processExitsTitle(card.processes.length, m)}
      icon={<PowerIcon aria-hidden className="size-3" />}
    >
      <div className="flex min-w-0 flex-col gap-2">
        {disclosure.visibleEntries.map(({ key, entry: process }) => (
          <div key={key} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <ToneDot tone={processExitTone(process)} />
            <span className="min-w-0 break-all font-mono text-foreground/90">{process.name}</span>
            <span className={toneTextClassName[processExitTone(process)]}>
              {processExitLabel(process, m)}
            </span>
            {process.restartCount > 0 ? (
              <span className="text-muted-foreground">
                {processRestartCountLabel(process.restartCount, m)}
              </span>
            ) : null}
          </div>
        ))}
      </div>
      <NoticeListToggle disclosure={disclosure} />
    </NoticeCardShell>
  );
}

function DiagnosticFile({
  file,
  workspaceRoot,
}: {
  readonly file: LateDiagnosticsSummary["files"][number];
  readonly workspaceRoot: string | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  const disclosure = useNoticeDisclosure(file.messages);
  return (
    <div className="min-w-0">
      <div className="break-all font-mono text-xs text-foreground/90">
        {formatWorkspaceRelativePath(file.path, ctx.markdownCwd ?? workspaceRoot)}
      </div>
      <div className="mt-0.5 text-xs text-muted-foreground">{file.summary}</div>
      <div className="mt-2 flex flex-col gap-1.5">
        {disclosure.visibleEntries.map((message) => (
          <div key={message.key} className="flex items-start gap-2 text-xs leading-relaxed">
            <span className="flex h-[1.125rem] items-center">
              <ToneDot
                tone={
                  message.severity === "error"
                    ? "critical"
                    : message.severity === "warning"
                      ? "caution"
                      : "neutral"
                }
              />
            </span>
            {message.location ? (
              <span className="shrink-0 font-mono text-muted-foreground">{message.location}</span>
            ) : null}
            <span className="min-w-0 break-words text-foreground/90">{message.text}</span>
          </div>
        ))}
      </div>
      <NoticeListToggle disclosure={disclosure} />
    </div>
  );
}

function LateDiagnosticsCard({
  card,
  workspaceRoot,
  ...props
}: NoticeProps<"late_diagnostics"> & { readonly workspaceRoot?: string | undefined }) {
  const m = useMessages();
  const summary = summarizeLateDiagnostics(card, m);
  const disclosure = useNoticeDisclosure(summary.files);
  return (
    <NoticeCardShell
      {...props}
      kind={card.kind}
      title={summary.title}
      icon={<StethoscopeIcon aria-hidden className="size-3" />}
    >
      <div className="flex min-w-0 flex-col gap-3">
        {disclosure.visibleEntries.map((file) => (
          <DiagnosticFile key={file.key} file={file} workspaceRoot={workspaceRoot} />
        ))}
      </div>
      <NoticeListToggle disclosure={disclosure} />
    </NoticeCardShell>
  );
}

function SkillLoadedRow({ card, createdAt, visibility }: NoticeProps<"skill_loaded">) {
  const ctx = use(TimelineRowCtx);
  const m = useMessages();
  return (
    <WorkLogRow
      data-v2-item-type="system_notice"
      data-v2-item-visibility={visibility}
      data-notice-card={card.kind}
      icon={<BookOpenIcon aria-hidden className="size-3.5 text-muted-foreground" />}
      label={<span>{skillLoadedTitle(card.name, m)}</span>}
      trailing={
        <TimelineRowTimestamp createdAt={createdAt} timestampFormat={ctx.timestampFormat} />
      }
    />
  );
}

export function NoticeCard({
  card,
  workspaceRoot,
  ...props
}: {
  readonly card: OrchestrationV2NoticeCard;
  readonly createdAt: string;
  readonly visibility?: string | undefined;
  readonly workspaceRoot?: string | undefined;
}) {
  switch (card.kind) {
    case "advisory":
      return <AdvisoryCard {...props} card={card} />;
    case "background_jobs":
      return <BackgroundJobsCard {...props} card={card} />;
    case "job_output":
      return <JobOutputCard {...props} card={card} />;
    case "agent_message":
      return <AgentMessageCard {...props} card={card} />;
    case "process_exits":
      return <ProcessExitsCard {...props} card={card} />;
    case "late_diagnostics":
      return <LateDiagnosticsCard {...props} card={card} workspaceRoot={workspaceRoot} />;
    case "skill_loaded":
      return <SkillLoadedRow {...props} card={card} />;
  }
}
