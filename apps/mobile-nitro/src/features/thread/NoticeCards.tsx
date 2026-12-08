import {
  NOTICE_CARD_COLLAPSE_THRESHOLD,
  advisorySeverityLabel,
  jobOutputOmittedLabel,
  jobOutputStateLabel,
  type LateDiagnosticsSummary,
  jobOutputTitle,
  type NoticeCardTone,
  processExitLabel,
  processExitsTitle,
  processExitTone,
  processRestartCountLabel,
  skillLoadedTitle,
  summarizeAdvisory,
  summarizeAgentMessage,
  summarizeBackgroundJobs,
  summarizeLateDiagnostics,
  withOccurrenceKeys,
} from "@t3tools/client-runtime/work-log/notice-cards";
import type { ThreadFeedActivity } from "@t3tools/client-runtime/work-log/thread-feed";
import type { OrchestrationV2NoticeCard } from "@t3tools/contracts";
import { formatMessageTimestamp } from "@t3tools/shared/messageTimestamp";
import { fileBasename, workspaceRelativeFilePath } from "@t3tools/shared/path";
import { msg, part, plural } from "gt-i18n";
import { type ReactNode, useState } from "react";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { MONO_FONT_ASSETS, useAppearanceTypography } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { type Theme, useTheme } from "../../ui/theme.ts";
import { Markdown } from "../markdown/Markdown.tsx";

type CardOf<Kind extends OrchestrationV2NoticeCard["kind"]> = Extract<
  OrchestrationV2NoticeCard,
  { kind: Kind }
>;

type CardProps<Kind extends OrchestrationV2NoticeCard["kind"]> = {
  readonly card: CardOf<Kind>;
  readonly createdAt: string;
  readonly onCopy: () => void;
};

function toneColor(theme: Theme, tone: NoticeCardTone): string {
  switch (tone) {
    case "positive":
      return theme.done;
    case "critical":
      return theme.danger;
    case "caution":
      return theme.warningForeground;
    case "neutral":
      return theme.muted;
  }
}

function NoticeDot(props: { readonly tone: NoticeCardTone }) {
  const theme = useTheme();
  return (
    <View
      layout={{ width: 6, height: 6, flexShrink: 0 }}
      style={{ cornerRadius: 3, background: toneColor(theme, props.tone) }}
    />
  );
}

function MonoText(props: {
  readonly text: string;
  readonly muted?: boolean;
  readonly singleLine?: boolean;
}) {
  const theme = useTheme();
  const typography = useAppearanceTypography();
  const font = typography.monoFont ?? MONO_FONT_ASSETS.meslo;
  return (
    <Text
      fontSize={12}
      lineHeight={17}
      color={props.muted ? theme.muted : theme.foreground}
      numberOfLines={props.singleLine ? 1 : 0}
      layout={{ flexShrink: 1 }}
      {...(font === undefined ? {} : { font })}
    >
      {props.text}
    </Text>
  );
}

function NoticeShell(props: {
  readonly title: string;
  readonly icon: string;
  readonly createdAt: string;
  readonly onCopy: () => void;
  readonly onPress: () => void;
  readonly meta?: ReactNode;
  readonly children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={props.onPress}
      onLongPress={props.onCopy}
      layout={{
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 8,
        borderWidth: 1,
        marginBottom: 4,
      }}
      style={{ background: theme.card, cornerRadius: 12, borderColor: theme.border }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <View
          layout={{ width: 24, height: 24, alignItems: "center", justifyContent: "center" }}
          style={{ background: theme.subtle, cornerRadius: 6 }}
        >
          <Icon name={props.icon} size={13} color={theme.iconSubtle} />
        </View>
        <View layout={{ flex: 1, gap: 3 }}>
          <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
            {props.title}
          </Text>
          {props.meta}
        </View>
        <Text fontSize={11} color={theme.muted}>
          {formatMessageTimestamp(props.createdAt)}
        </Text>
      </View>
      {props.children}
    </Pressable>
  );
}

function useCollapsedItems<T>(items: ReadonlyArray<T>) {
  const [expanded, setExpanded] = useState(false);
  const collapsible = items.length > NOTICE_CARD_COLLAPSE_THRESHOLD;
  const visible = collapsible && !expanded ? items.slice(0, NOTICE_CARD_COLLAPSE_THRESHOLD) : items;
  return {
    visible,
    expanded,
    collapsible,
    hiddenCount: items.length - visible.length,
    toggle: () => setExpanded((current) => !current),
  };
}

function CollapseLabel(props: { readonly expanded: boolean; readonly hiddenCount: number }) {
  const theme = useTheme();
  const m = useMessages();
  return (
    <Text fontSize={12} fontWeight="medium" color={theme.muted}>
      {props.expanded
        ? m(msg("Show fewer"))
        : m(
            msg`Show ${plural(
              { count: props.hiddenCount },
              {
                one: part`${{ count: props.hiddenCount }} more`,
                other: part`${{ count: props.hiddenCount }} more`,
              },
            )}`,
          )}
    </Text>
  );
}

function AdvisoryCard(props: CardProps<"advisory">) {
  const theme = useTheme();
  const m = useMessages();
  const summary = summarizeAdvisory(props.card, m);
  const list = useCollapsedItems(summary.notes);
  const severityTone = (severity: (typeof summary.notes)[number]["severity"]): NoticeCardTone =>
    severity === "blocker" ? "critical" : severity === "concern" ? "caution" : "neutral";
  return (
    <NoticeShell
      title={summary.sourceLabel}
      icon="text.bubble"
      createdAt={props.createdAt}
      onCopy={props.onCopy}
      onPress={list.toggle}
      meta={
        <View layout={{ flexDirection: "row", flexWrap: "wrap", columnGap: 10, rowGap: 4 }}>
          {summary.headingParts.map((entry) => (
            <View
              key={entry.severity}
              layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}
            >
              <NoticeDot tone={severityTone(entry.severity)} />
              <Text fontSize={12} color={theme.muted}>
                {entry.label}
              </Text>
            </View>
          ))}
        </View>
      }
    >
      {list.visible.map((entry, index) => (
        <View
          key={entry.key}
          layout={{ gap: 4, ...(index > 0 ? { paddingTop: 6, borderTopWidth: 1 } : {}) }}
          style={{ borderColor: theme.border }}
        >
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <NoticeDot tone={severityTone(entry.severity)} />
            <Text fontSize={12} color={theme.muted}>
              {advisorySeverityLabel(entry.severity, m)}
            </Text>
            {summary.showPerNoteAdvisor &&
            entry.advisor !== undefined &&
            entry.advisor !== "default" ? (
              <Text fontSize={12} fontWeight="medium" color={theme.muted}>
                {entry.advisor}
              </Text>
            ) : null}
          </View>
          <Text fontSize={14} lineHeight={20} color={theme.foreground}>
            {entry.note}
          </Text>
        </View>
      ))}
      {list.collapsible ? (
        <CollapseLabel expanded={list.expanded} hiddenCount={list.hiddenCount} />
      ) : null}
    </NoticeShell>
  );
}

function BackgroundJobsCard(props: CardProps<"background_jobs">) {
  const theme = useTheme();
  const m = useMessages();
  const summary = summarizeBackgroundJobs(props.card, m);
  const list = useCollapsedItems(summary.jobs);
  const [outputExpanded, setOutputExpanded] = useState(false);
  const taskOutput = props.card.jobs.some((job) => job.jobType === "task");
  return (
    <NoticeShell
      title={summary.title}
      icon={taskOutput ? "cpu" : "terminal"}
      createdAt={props.createdAt}
      onCopy={props.onCopy}
      onPress={list.toggle}
    >
      {list.visible.map((job) => (
        <View key={job.id} layout={{ gap: 3 }}>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <NoticeDot tone={job.tone} />
            <View layout={{ flex: 1 }}>
              {job.isTask ? (
                <Text fontSize={14} color={theme.foreground} numberOfLines={1}>
                  {job.label}
                </Text>
              ) : (
                <MonoText text={job.label} singleLine />
              )}
            </View>
            <Text fontSize={12} color={toneColor(theme, job.tone)}>
              {job.statusLabel}
            </Text>
          </View>
          {job.detail ? (
            <Text fontSize={12} color={theme.muted}>
              {job.detail}
            </Text>
          ) : null}
          {job.meta ? (
            <Text fontSize={11} color={theme.muted} textAlign="end">
              {job.meta}
            </Text>
          ) : null}
        </View>
      ))}
      {list.collapsible ? (
        <CollapseLabel expanded={list.expanded} hiddenCount={list.hiddenCount} />
      ) : null}
      {props.card.output !== undefined ? (
        <View layout={{ gap: 6 }}>
          <Pressable
            onPress={() => setOutputExpanded((current) => !current)}
            onLongPress={props.onCopy}
            layout={{ minHeight: 32, justifyContent: "center" }}
          >
            <Text fontSize={12} fontWeight="medium" color={theme.muted}>
              {outputExpanded ? m(msg("Hide output")) : m(msg("Show output"))}
            </Text>
          </Pressable>
          {outputExpanded ? (
            <ScrollView layout={{ flex: undefined, maxHeight: 240 }}>
              <ScrollViewContent
                layout={{ padding: 8 }}
                style={{ background: theme.codeBackground, cornerRadius: 6 }}
              >
                {taskOutput ? (
                  <Markdown text={props.card.output} />
                ) : (
                  <MonoText text={props.card.output} />
                )}
              </ScrollViewContent>
            </ScrollView>
          ) : null}
          {props.card.outputTruncated ? (
            <Text fontSize={11} color={theme.muted}>
              {m(msg("Output truncated"))}
            </Text>
          ) : null}
        </View>
      ) : null}
    </NoticeShell>
  );
}

function JobOutputCard(props: CardProps<"job_output">) {
  const theme = useTheme();
  const m = useMessages();
  const list = useCollapsedItems(props.card.reports);
  return (
    <NoticeShell
      title={jobOutputTitle(props.card.reports.length, m)}
      icon="eye"
      createdAt={props.createdAt}
      onCopy={props.onCopy}
      onPress={list.toggle}
    >
      {list.visible.map((report) => (
        <View key={report.id} layout={{ gap: 5 }}>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <NoticeDot tone={report.state === "running" ? "positive" : "neutral"} />
            <View layout={{ flex: 1 }}>
              <MonoText text={report.id} singleLine />
            </View>
            <Text fontSize={12} color={theme.muted}>
              {jobOutputStateLabel(report.state, m)}
            </Text>
          </View>
          {report.pattern ? <MonoText text={`/${report.pattern}/`} muted /> : null}
          <ScrollView layout={{ flex: undefined, maxHeight: 200 }}>
            <ScrollViewContent
              layout={{ padding: 8 }}
              style={{ background: theme.codeBackground, cornerRadius: 6 }}
            >
              <MonoText text={report.lines.join("\n")} />
            </ScrollViewContent>
          </ScrollView>
          {report.omitted > 0 ? (
            <Text fontSize={11} color={theme.muted}>
              {jobOutputOmittedLabel(report.omitted, m)}
            </Text>
          ) : null}
        </View>
      ))}
      {list.collapsible ? (
        <CollapseLabel expanded={list.expanded} hiddenCount={list.hiddenCount} />
      ) : null}
    </NoticeShell>
  );
}

function AgentMessageCard(props: CardProps<"agent_message">) {
  const theme = useTheme();
  const m = useMessages();
  const summary = summarizeAgentMessage(props.card, m);
  const [expanded, setExpanded] = useState(false);
  const collapsible = props.card.body.length > 240 || /(?:[^\n]*\n){6}/.test(props.card.body);
  return (
    <NoticeShell
      title={summary.title}
      icon="bubble.left.and.bubble.right"
      createdAt={props.createdAt}
      onCopy={props.onCopy}
      onPress={() => setExpanded((current) => !current)}
      meta={
        summary.to === undefined || props.card.channel === "relay" ? undefined : (
          <Text fontSize={11} color={theme.muted}>
            {m(msg`To ${{ name: summary.to }}`)}
          </Text>
        )
      }
    >
      <Text fontSize={14} lineHeight={20} color={theme.foreground} numberOfLines={expanded ? 0 : 6}>
        {props.card.body}
      </Text>
      {collapsible ? (
        <Text fontSize={12} fontWeight="medium" color={theme.muted}>
          {expanded ? m(msg("Show fewer")) : m(msg("Show more"))}
        </Text>
      ) : null}
    </NoticeShell>
  );
}

function ProcessExitsCard(props: CardProps<"process_exits">) {
  const theme = useTheme();
  const m = useMessages();
  const list = useCollapsedItems(
    withOccurrenceKeys(props.card.processes, (process) => process.name),
  );
  return (
    <NoticeShell
      title={processExitsTitle(props.card.processes.length, m)}
      icon="stop.fill"
      createdAt={props.createdAt}
      onCopy={props.onCopy}
      onPress={list.toggle}
    >
      {list.visible.map(({ key, entry: process }) => (
        <View key={key} layout={{ gap: 3 }}>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <NoticeDot tone={processExitTone(process)} />
            <View layout={{ flex: 1 }}>
              <MonoText text={process.name} singleLine />
            </View>
            <Text fontSize={12} color={toneColor(theme, processExitTone(process))}>
              {processExitLabel(process, m)}
            </Text>
          </View>
          {process.restartCount > 0 ? (
            <Text fontSize={11} color={theme.muted}>
              {processRestartCountLabel(process.restartCount, m)}
            </Text>
          ) : null}
        </View>
      ))}
      {list.collapsible ? (
        <CollapseLabel expanded={list.expanded} hiddenCount={list.hiddenCount} />
      ) : null}
    </NoticeShell>
  );
}

type DiagnosticFile = LateDiagnosticsSummary["files"][number];

function DiagnosticFileRow(props: {
  readonly file: DiagnosticFile;
  readonly workspaceRoot: string | null;
  readonly onCopy: () => void;
}) {
  const theme = useTheme();
  const list = useCollapsedItems(props.file.messages);
  const relativePath = workspaceRelativeFilePath(props.file.path, props.workspaceRoot);
  const basename = fileBasename(props.file.path);
  const directory = props.file.path.slice(0, -basename.length);
  return (
    <View layout={{ gap: 5 }}>
      <MonoText text={relativePath ?? basename} />
      {relativePath === null && directory ? <MonoText text={directory} muted /> : null}
      <Text fontSize={12} color={theme.muted}>
        {props.file.summary}
      </Text>
      {list.visible.map((message) => (
        <View key={message.key} layout={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
          <View layout={{ height: 18, justifyContent: "center" }}>
            <NoticeDot
              tone={
                message.severity === "error"
                  ? "critical"
                  : message.severity === "warning"
                    ? "caution"
                    : "neutral"
              }
            />
          </View>
          <View layout={{ flex: 1, gap: 2 }}>
            {message.location ? <MonoText text={message.location} muted /> : null}
            <Text fontSize={12} lineHeight={18} color={theme.foreground}>
              {message.text}
            </Text>
          </View>
        </View>
      ))}
      {list.collapsible ? (
        <Pressable
          onPress={list.toggle}
          onLongPress={props.onCopy}
          layout={{ minHeight: 32, justifyContent: "center" }}
        >
          <CollapseLabel expanded={list.expanded} hiddenCount={list.hiddenCount} />
        </Pressable>
      ) : null}
    </View>
  );
}

function LateDiagnosticsCard(
  props: CardProps<"late_diagnostics"> & { readonly workspaceRoot: string | null },
) {
  const m = useMessages();
  const summary = summarizeLateDiagnostics(props.card, m);
  const list = useCollapsedItems(summary.files);
  return (
    <NoticeShell
      title={summary.title}
      icon="stethoscope"
      createdAt={props.createdAt}
      onCopy={props.onCopy}
      onPress={list.toggle}
    >
      {list.visible.map((file) => (
        <DiagnosticFileRow
          key={file.key}
          file={file}
          workspaceRoot={props.workspaceRoot}
          onCopy={props.onCopy}
        />
      ))}
      {list.collapsible ? (
        <CollapseLabel expanded={list.expanded} hiddenCount={list.hiddenCount} />
      ) : null}
    </NoticeShell>
  );
}

function SkillLoadedRow(props: CardProps<"skill_loaded">) {
  const theme = useTheme();
  const m = useMessages();
  return (
    <Pressable
      onPress={props.onCopy}
      onLongPress={props.onCopy}
      layout={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 }}
    >
      <View layout={{ width: 20, alignItems: "center" }}>
        <Icon name="book" size={14} color={theme.iconSubtle} />
      </View>
      <Text fontSize={14} color={theme.muted} numberOfLines={1} layout={{ flex: 1 }}>
        {skillLoadedTitle(props.card.name, m)}
      </Text>
    </Pressable>
  );
}

export function NoticeCardRow(props: {
  readonly row: ThreadFeedActivity;
  readonly card: OrchestrationV2NoticeCard;
  readonly workspaceRoot: string | null;
  readonly onCopy: () => void;
}) {
  const { card } = props;
  const shared = { createdAt: props.row.createdAt, onCopy: props.onCopy };
  switch (card.kind) {
    case "advisory":
      return <AdvisoryCard card={card} {...shared} />;
    case "background_jobs":
      return <BackgroundJobsCard card={card} {...shared} />;
    case "job_output":
      return <JobOutputCard card={card} {...shared} />;
    case "agent_message":
      return <AgentMessageCard card={card} {...shared} />;
    case "process_exits":
      return <ProcessExitsCard card={card} {...shared} />;
    case "late_diagnostics":
      return <LateDiagnosticsCard card={card} workspaceRoot={props.workspaceRoot} {...shared} />;
    case "skill_loaded":
      return <SkillLoadedRow card={card} {...shared} />;
    default: {
      const exhaustive: never = card;
      return exhaustive;
    }
  }
}
