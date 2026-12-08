import {
  ADVISORY_COLLAPSE_THRESHOLD,
  advisorySeverityLabel,
  summarizeAdvisory,
} from "@t3tools/client-runtime/work-log/presentation";
import type { OrchestrationV2Advisory, OrchestrationV2AdvisorySeverity } from "@t3tools/contracts";
import { useSyncLayout } from "@legendapp/list/react";
import { part, plural, useGT, useMessages } from "gt-react";
import { InfoIcon, LightbulbIcon, OctagonAlertIcon, TriangleAlertIcon } from "lucide-react";
import { use, useState } from "react";

import { cn } from "~/lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { InlineButton } from "../ui/button";
import { MESSAGE_HEADING_LEVEL, TimelineRowTimestamp } from "./TimelineRowParts";
import { TimelineRowCtx } from "./timelineRowContext";

function AdvisorySeverityIcon({
  severity,
  className,
}: {
  readonly severity: OrchestrationV2AdvisorySeverity;
  readonly className?: string;
}) {
  switch (severity) {
    case "blocker":
      return (
        <OctagonAlertIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 text-destructive", className)}
        />
      );
    case "concern":
      return (
        <TriangleAlertIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 text-warning", className)}
        />
      );
    case "nit":
      return (
        <LightbulbIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 text-muted-foreground", className)}
        />
      );
    case "note":
      return (
        <InfoIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 text-muted-foreground", className)}
        />
      );
  }
}

function severityTextClassName(severity: OrchestrationV2AdvisorySeverity): string {
  switch (severity) {
    case "blocker":
      return "text-destructive-foreground";
    case "concern":
      return "text-warning-foreground";
    case "nit":
    case "note":
      return "text-foreground";
  }
}

function cardSurfaceClassName(severity: OrchestrationV2AdvisorySeverity): string {
  switch (severity) {
    case "blocker":
      return "border-destructive/30 bg-destructive/5";
    case "concern":
      return "border-warning/30 bg-warning-surface";
    case "nit":
    case "note":
      return "border-border/60 bg-card";
  }
}

export function AdvisoryCard({
  advisory,
  createdAt,
  visibility,
}: {
  readonly advisory: OrchestrationV2Advisory;
  readonly createdAt: string;
  readonly visibility?: string | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const m = useMessages();
  const syncLayout = useSyncLayout();
  const [expanded, setExpanded] = useState(false);

  const summary = summarizeAdvisory(advisory, m);
  if (summary.notes.length === 0) return null;

  const collapsible = summary.notes.length > ADVISORY_COLLAPSE_THRESHOLD;
  const visibleNotes =
    collapsible && !expanded ? summary.notes.slice(0, ADVISORY_COLLAPSE_THRESHOLD) : summary.notes;
  const hiddenCount = summary.notes.length - visibleNotes.length;

  const toggleExpanded = () => {
    setExpanded((current) => !current);
    syncLayout();
  };

  return (
    <div
      data-v2-item-type="system_notice"
      data-v2-item-visibility={visibility}
      data-advisory-severity={summary.severity}
      className={cn(
        "group/row flex min-w-0 flex-col gap-2 rounded-xl border px-3.5 py-3",
        cardSurfaceClassName(summary.severity),
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <AdvisorySeverityIcon severity={summary.severity} />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-xs font-medium">
          {summary.headingParts.map((entry, index) => (
            <span key={entry.severity} className="inline-flex items-center gap-1.5">
              {index > 0 ? (
                <span aria-hidden className="text-muted-foreground/60">
                  ·
                </span>
              ) : null}
              <span className={severityTextClassName(entry.severity)}>{entry.label}</span>
            </span>
          ))}
        </div>
        <span className="shrink-0 text-xs text-muted-foreground">{summary.sourceLabel}</span>
        <TimelineRowTimestamp createdAt={createdAt} timestampFormat={ctx.timestampFormat} />
      </div>

      {summary.notes.length === 1 ? (
        <div className="min-w-0">
          <ChatMarkdown
            className="text-sm leading-relaxed text-foreground/90"
            text={visibleNotes[0]!.note}
            cwd={ctx.markdownCwd}
            threadRef={ctx.threadRef ?? undefined}
            skills={ctx.skills}
            headingLevelOffset={MESSAGE_HEADING_LEVEL}
            onUseArtifactTemplate={ctx.onUseArtifactTemplate}
            onImageExpand={ctx.onImageExpand}
            lineBreaks
          />
        </div>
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
                <span className="mt-1 shrink-0">
                  <AdvisorySeverityIcon severity={entry.severity} />
                  <span className="sr-only">{advisorySeverityLabel(entry.severity, m)}</span>
                </span>
                <div className="min-w-0 flex-1">
                  {advisorName !== null ? (
                    <span className="mb-0.5 block text-xs font-medium text-muted-foreground">
                      {advisorName}
                    </span>
                  ) : null}
                  <ChatMarkdown
                    className="text-sm leading-relaxed text-foreground/90"
                    text={entry.note}
                    cwd={ctx.markdownCwd}
                    threadRef={ctx.threadRef ?? undefined}
                    skills={ctx.skills}
                    headingLevelOffset={MESSAGE_HEADING_LEVEL}
                    onUseArtifactTemplate={ctx.onUseArtifactTemplate}
                    onImageExpand={ctx.onImageExpand}
                    lineBreaks
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {collapsible ? (
        <div className="pt-0.5">
          <InlineButton type="button" onClick={toggleExpanded}>
            {expanded
              ? gt`Show fewer`
              : gt`Show ${plural(
                  { count: hiddenCount },
                  {
                    one: part`${{ count: hiddenCount }} more`,
                    other: part`${{ count: hiddenCount }} more`,
                  },
                )}`}
          </InlineButton>
        </div>
      ) : null}
    </div>
  );
}
