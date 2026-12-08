import type {
  OrchestrationV2AdvisorySeverity,
  OrchestrationV2NoticeCard,
} from "@t3tools/contracts";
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
  type NoticeCardTone,
} from "@t3tools/client-runtime/work-log/notice-cards";
import { T, part, plural, useGT, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import type { AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { basename, resolveWorkspaceRelativeFilePath } from "../files/filePath";
import { WorkLogIconSlot, WorkLogLabel, WorkLogPressable } from "./work-log-layout";

type NoticeRowProps = {
  readonly card: OrchestrationV2NoticeCard;
  readonly icon: ReactNode;
  readonly createdAt: string;
  readonly copied: boolean;
  readonly expanded: boolean;
  readonly workspaceRoot: string | null | undefined;
  readonly onCopy: () => void;
  readonly onToggle: () => void;
  readonly renderMarkdown: (text: string) => ReactNode;
};

type CardProps<Kind extends OrchestrationV2NoticeCard["kind"]> = Omit<NoticeRowProps, "card"> & {
  readonly card: Extract<OrchestrationV2NoticeCard, { kind: Kind }>;
};

const TONE_DOT_CLASS_NAME: Record<NoticeCardTone, string> = {
  positive: "bg-adaptive-emerald-600-400",
  critical: "bg-danger-foreground",
  caution: "bg-warning-foreground",
  neutral: "bg-foreground-muted/40",
};

const TONE_TEXT_CLASS_NAME: Record<NoticeCardTone, string> = {
  positive: "text-adaptive-emerald-600-400",
  critical: "text-danger-foreground",
  caution: "text-warning-foreground",
  neutral: "text-foreground-muted",
};

const ADVISORY_SEVERITY_DOT_CLASS_NAME: Record<OrchestrationV2AdvisorySeverity, string> = {
  blocker: "bg-danger-foreground",
  concern: "bg-warning-foreground",
  nit: "bg-foreground-muted/60",
  note: "bg-foreground-muted/30",
};

function AdvisorySeverityDot(props: { readonly severity: OrchestrationV2AdvisorySeverity }) {
  return (
    <View
      className={cn("h-1.5 w-1.5 rounded-full", ADVISORY_SEVERITY_DOT_CLASS_NAME[props.severity])}
    />
  );
}

function NoticeToneDot(props: { readonly tone: NoticeCardTone }) {
  return <View className={cn("h-1.5 w-1.5 rounded-full", TONE_DOT_CLASS_NAME[props.tone])} />;
}

function visibleEntries<Entry>(entries: ReadonlyArray<Entry>, expanded: boolean) {
  return !expanded && entries.length > NOTICE_CARD_COLLAPSE_THRESHOLD
    ? entries.slice(0, NOTICE_CARD_COLLAPSE_THRESHOLD)
    : entries;
}

function CopiedLabel() {
  return (
    <Text className="pr-1 font-t3-medium text-3xs text-adaptive-emerald-600-400">
      <T>Copied</T>
    </Text>
  );
}

function NoticeCardShell(
  props: Omit<NoticeRowProps, "card"> & {
    readonly title: string;
    readonly meta?: ReactNode;
    readonly children: ReactNode;
  },
) {
  const gt = useGT();
  const timestamp = new Date(props.createdAt);
  return (
    <WorkLogPressable
      accessibilityLabel={props.title}
      accessibilityHint={gt`Long press to copy.`}
      onLongPress={props.onCopy}
    >
      <View className="mb-1 min-w-0 flex-1 gap-2 rounded-xl border border-border bg-card px-3 py-2.5">
        <View className="flex-row flex-wrap items-center gap-1.5">
          <WorkLogIconSlot>{props.icon}</WorkLogIconSlot>
          <Text className="min-w-0 shrink font-t3-medium text-xs text-foreground">
            {props.title}
          </Text>
          {props.meta}
          <View className="min-w-0 flex-1" />
          {props.copied ? <CopiedLabel /> : null}
          <Text
            accessibilityLabel={timestamp.toLocaleString()}
            className="text-3xs text-foreground-muted"
          >
            {timestamp.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
          </Text>
        </View>
        {props.children}
      </View>
    </WorkLogPressable>
  );
}

function NoticeCardToggle(props: {
  readonly expanded: boolean;
  readonly hiddenCount: number;
  readonly output?: boolean;
  readonly body?: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  if (props.hiddenCount === 0 && !props.output && !props.body) return null;
  const label = props.output
    ? props.hiddenCount > 0
      ? props.expanded
        ? gt`Show fewer and hide output`
        : gt`Show ${plural(
            { count: props.hiddenCount },
            {
              one: part`${{ count: props.hiddenCount }} more and output`,
              other: part`${{ count: props.hiddenCount }} more and output`,
            },
          )}`
      : props.expanded
        ? gt`Hide output`
        : gt`Show output`
    : props.expanded
      ? gt`Show fewer`
      : props.body
        ? gt`Show more`
        : gt`Show ${plural(
            { count: props.hiddenCount },
            {
              one: part`${{ count: props.hiddenCount }} more`,
              other: part`${{ count: props.hiddenCount }} more`,
            },
          )}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: props.expanded }}
      onPress={props.onToggle}
      hitSlop={8}
      className="self-start pt-0.5"
    >
      <Text className="font-t3-medium text-xs text-foreground-muted">{label}</Text>
    </Pressable>
  );
}

function AdvisoryNoticeCard(props: CardProps<"advisory">) {
  const messages = useMessages();
  const summary = summarizeAdvisory(props.card, messages);
  const notes = visibleEntries(summary.notes, props.expanded);
  return (
    <NoticeCardShell
      {...props}
      title={summary.sourceLabel}
      meta={
        <View className="min-w-0 flex-row flex-wrap items-center gap-x-2.5 gap-y-1 pl-1">
          {summary.headingParts.map((entry) => (
            <View key={entry.severity} className="flex-row items-center gap-1.5">
              <AdvisorySeverityDot severity={entry.severity} />
              <Text className="text-xs text-foreground-muted">{entry.label}</Text>
            </View>
          ))}
        </View>
      }
    >
      {notes.map((entry, index) => {
        const advisor =
          summary.showPerNoteAdvisor && entry.advisor !== undefined && entry.advisor !== "default"
            ? entry.advisor
            : null;
        return (
          <View
            key={entry.key}
            className={cn(
              "flex-row items-start gap-2",
              index > 0 && "border-t border-border/50 pt-2",
            )}
          >
            {summary.notes.length > 1 ? (
              <View className={cn("justify-center", advisor !== null ? "h-4" : "h-5")}>
                <AdvisorySeverityDot severity={entry.severity} />
              </View>
            ) : null}
            <View className="min-w-0 flex-1 gap-0.5">
              {advisor !== null ? (
                <Text className="font-t3-medium text-xs text-foreground-muted">{advisor}</Text>
              ) : null}
              <Text
                selectable
                accessibilityLabel={
                  summary.notes.length > 1
                    ? `${advisorySeverityLabel(entry.severity, messages)}: ${entry.note}`
                    : entry.note
                }
                className="text-sm leading-5 text-foreground"
              >
                {entry.note}
              </Text>
            </View>
          </View>
        );
      })}
      <NoticeCardToggle
        {...props}
        hiddenCount={Math.max(0, summary.notes.length - NOTICE_CARD_COLLAPSE_THRESHOLD)}
      />
    </NoticeCardShell>
  );
}

function BackgroundJobsNoticeCard(props: CardProps<"background_jobs">) {
  const messages = useMessages();
  const summary = summarizeBackgroundJobs(props.card, messages);
  const hasOutput = props.card.output !== undefined;
  const taskOutput = props.card.jobs.every((job) => job.jobType === "task");
  return (
    <NoticeCardShell {...props} title={summary.title}>
      {visibleEntries(summary.jobs, props.expanded).map((job) => (
        <View key={job.id} className="flex-row items-start gap-2">
          <View className="h-5 justify-center">
            <NoticeToneDot tone={job.tone} />
          </View>
          <View className="min-w-0 flex-1 gap-0.5">
            <Text
              selectable
              numberOfLines={1}
              className={cn("text-xs text-foreground", !job.isTask && "font-mono")}
            >
              {job.label}
            </Text>
            {job.detail ? (
              <Text selectable className="text-xs text-foreground-muted">
                {job.detail}
              </Text>
            ) : null}
          </View>
          <View className="shrink items-end gap-0.5">
            <Text className={cn("text-2xs", TONE_TEXT_CLASS_NAME[job.tone])}>
              {job.statusLabel}
            </Text>
            {job.meta ? <Text className="text-3xs text-foreground-muted">{job.meta}</Text> : null}
          </View>
        </View>
      ))}
      <NoticeCardToggle
        {...props}
        hiddenCount={Math.max(0, summary.jobs.length - NOTICE_CARD_COLLAPSE_THRESHOLD)}
        output={hasOutput}
      />
      {hasOutput && props.expanded ? (
        <View className="max-h-64 rounded-md bg-subtle p-2">
          <ScrollView nestedScrollEnabled>
            {taskOutput ? (
              props.renderMarkdown(props.card.output ?? "")
            ) : (
              <Text selectable className="font-mono text-xs leading-5 text-foreground">
                {props.card.output}
              </Text>
            )}
          </ScrollView>
          {props.card.outputTruncated ? (
            <Text className="mt-1 text-2xs text-foreground-muted">
              <T>Output truncated</T>
            </Text>
          ) : null}
        </View>
      ) : null}
    </NoticeCardShell>
  );
}

function JobOutputNoticeCard(props: CardProps<"job_output">) {
  const messages = useMessages();
  return (
    <NoticeCardShell {...props} title={jobOutputTitle(props.card.reports.length, messages)}>
      {visibleEntries(props.card.reports, props.expanded).map((report) => (
        <View key={report.id} className="gap-1">
          <View className="flex-row items-center gap-1.5">
            <NoticeToneDot tone={report.state === "running" ? "positive" : "neutral"} />
            <Text selectable className="min-w-0 shrink font-mono text-xs text-foreground">
              {report.id}
            </Text>
            <Text className="text-2xs text-foreground-muted">
              {jobOutputStateLabel(report.state, messages)}
            </Text>
          </View>
          {report.pattern ? (
            <Text selectable className="font-mono text-2xs text-foreground-muted">
              /{report.pattern}/
            </Text>
          ) : null}
          {report.lines.length > 0 ? (
            <ScrollView nestedScrollEnabled className="max-h-64 rounded-md bg-subtle p-2">
              <Text selectable className="font-mono text-xs leading-5 text-foreground">
                {report.lines.join("\n")}
              </Text>
            </ScrollView>
          ) : null}
          {report.omitted > 0 ? (
            <Text className="text-2xs text-foreground-muted">
              {jobOutputOmittedLabel(report.omitted, messages)}
            </Text>
          ) : null}
        </View>
      ))}
      <NoticeCardToggle
        {...props}
        hiddenCount={Math.max(0, props.card.reports.length - NOTICE_CARD_COLLAPSE_THRESHOLD)}
      />
    </NoticeCardShell>
  );
}

function AgentMessageNoticeCard(props: CardProps<"agent_message">) {
  const messages = useMessages();
  const summary = summarizeAgentMessage(props.card, messages);
  const collapsible = props.card.body.length > 240 || props.card.body.split("\n").length > 6;
  return (
    <NoticeCardShell {...props} title={summary.title}>
      <Text
        selectable
        numberOfLines={!props.expanded && collapsible ? 6 : undefined}
        className="text-sm leading-5 text-foreground"
      >
        {props.card.body}
      </Text>
      <NoticeCardToggle {...props} hiddenCount={0} body={collapsible} />
    </NoticeCardShell>
  );
}

function ProcessExitsNoticeCard(props: CardProps<"process_exits">) {
  const messages = useMessages();
  return (
    <NoticeCardShell {...props} title={processExitsTitle(props.card.processes.length, messages)}>
      {visibleEntries(
        withOccurrenceKeys(props.card.processes, (process) => process.name),
        props.expanded,
      ).map(({ key, entry: process }) => {
        const tone = processExitTone(process);
        return (
          <View key={key} className="flex-row items-start gap-2">
            <View className="h-5 justify-center">
              <NoticeToneDot tone={tone} />
            </View>
            <View className="min-w-0 flex-1 gap-0.5">
              <Text selectable className="font-mono text-xs text-foreground">
                {process.name}
              </Text>
              <Text className={cn("text-xs", TONE_TEXT_CLASS_NAME[tone])}>
                {processExitLabel(process, messages)}
              </Text>
              {process.restartCount > 0 ? (
                <Text className="text-2xs text-foreground-muted">
                  {processRestartCountLabel(process.restartCount, messages)}
                </Text>
              ) : null}
            </View>
          </View>
        );
      })}
      <NoticeCardToggle
        {...props}
        hiddenCount={Math.max(0, props.card.processes.length - NOTICE_CARD_COLLAPSE_THRESHOLD)}
      />
    </NoticeCardShell>
  );
}

function LateDiagnosticsNoticeCard(props: CardProps<"late_diagnostics">) {
  const messages = useMessages();
  const summary = summarizeLateDiagnostics(props.card, messages);
  const collapsedFiles = visibleEntries(summary.files, false);
  const hiddenCount =
    summary.files.length -
    collapsedFiles.length +
    collapsedFiles.reduce(
      (count, file) => count + Math.max(0, file.messages.length - NOTICE_CARD_COLLAPSE_THRESHOLD),
      0,
    );
  return (
    <NoticeCardShell {...props} title={summary.title}>
      {visibleEntries(summary.files, props.expanded).map((file) => {
        const relativePath = resolveWorkspaceRelativeFilePath(props.workspaceRoot, file.path);
        const name = relativePath ?? basename(file.path);
        const directory =
          relativePath === null ? file.path.slice(0, file.path.length - name.length) : null;
        return (
          <View key={file.key} className="gap-1">
            <View className="flex-row items-center gap-1.5">
              <NoticeToneDot tone={file.tone} />
              <Text selectable className="min-w-0 shrink font-mono text-xs text-foreground">
                {name}
              </Text>
            </View>
            {directory ? (
              <Text selectable className="font-mono text-2xs text-foreground-muted">
                {directory}
              </Text>
            ) : null}
            <Text selectable className="text-xs text-foreground-muted">
              {file.summary}
            </Text>
            {visibleEntries(file.messages, props.expanded).map((message) => (
              <View key={message.key} className="flex-row items-start gap-1.5">
                <View className="h-5 justify-center">
                  <NoticeToneDot
                    tone={
                      message.severity === "error"
                        ? "critical"
                        : message.severity === "warning"
                          ? "caution"
                          : "neutral"
                    }
                  />
                </View>
                {message.location ? (
                  <Text className="font-mono text-2xs leading-5 text-foreground-muted">
                    {message.location}
                  </Text>
                ) : null}
                <Text selectable className="min-w-0 flex-1 text-xs leading-5 text-foreground">
                  {message.text}
                </Text>
              </View>
            ))}
          </View>
        );
      })}
      <NoticeCardToggle {...props} hiddenCount={hiddenCount} />
    </NoticeCardShell>
  );
}

function SkillLoadedNoticeRow(props: CardProps<"skill_loaded">) {
  const gt = useGT();
  const messages = useMessages();
  const title = skillLoadedTitle(props.card.name, messages);
  return (
    <WorkLogPressable
      accessibilityLabel={title}
      accessibilityHint={gt`Long press to copy.`}
      onLongPress={props.onCopy}
    >
      <WorkLogIconSlot>{props.icon}</WorkLogIconSlot>
      <WorkLogLabel>{title}</WorkLogLabel>
      {props.copied ? <CopiedLabel /> : null}
    </WorkLogPressable>
  );
}

export function noticeCardIcon(card: OrchestrationV2NoticeCard): AppSymbolName {
  switch (card.kind) {
    case "advisory":
      return "text.bubble";
    case "background_jobs":
      return card.jobs.every((job) => job.jobType === "task") ? "robot" : "terminal";
    case "job_output":
      return "eye";
    case "agent_message":
      return "bubble.left.and.bubble.right";
    case "process_exits":
      return "power";
    case "late_diagnostics":
      return "stethoscope";
    case "skill_loaded":
      return "book";
  }
}

export function ThreadNoticeCard({ card, ...props }: NoticeRowProps) {
  switch (card.kind) {
    case "advisory":
      return <AdvisoryNoticeCard {...props} card={card} />;
    case "background_jobs":
      return <BackgroundJobsNoticeCard {...props} card={card} />;
    case "job_output":
      return <JobOutputNoticeCard {...props} card={card} />;
    case "agent_message":
      return <AgentMessageNoticeCard {...props} card={card} />;
    case "process_exits":
      return <ProcessExitsNoticeCard {...props} card={card} />;
    case "late_diagnostics":
      return <LateDiagnosticsNoticeCard {...props} card={card} />;
    case "skill_loaded":
      return <SkillLoadedNoticeRow {...props} card={card} />;
  }
}
