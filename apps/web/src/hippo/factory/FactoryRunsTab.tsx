import type { FactoryRunSummary, VerificationArtifact } from "@hippo/factory/contracts";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, Var, plural, part, useGT, useMessages } from "gt-react";
import {
  ActivityIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  FileSearchIcon,
  ImageIcon,
  MessageSquareIcon,
  XCircleIcon,
} from "lucide-react";
import { useState } from "react";

import { PullRequestGlyph } from "../../components/pullRequest/pullRequestIcons";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import {
  FACTORY_STAGES,
  FACTORY_STAGE_LABELS,
  fetchRunEvidence,
  isSafeExternalHttpUrl,
} from "./factoryApi";

interface EvidenceEntryState {
  readonly loading: boolean;
  readonly error: string | null;
  readonly artifacts: ReadonlyArray<VerificationArtifact> | null;
}

function runStatusBadgeVariant(
  status: string,
): "success" | "error" | "warning" | "info" | "secondary" {
  const normalized = status.trim().toLowerCase();
  if (
    normalized === "completed" ||
    normalized === "succeeded" ||
    normalized === "passed" ||
    normalized === "shipped"
  ) {
    return "success";
  }
  if (normalized === "failed" || normalized === "error" || normalized === "denied") {
    return "error";
  }
  if (
    normalized === "waiting" ||
    normalized === "paused" ||
    normalized === "needs_approval" ||
    normalized === "pending"
  ) {
    return "warning";
  }
  if (normalized === "running" || normalized === "active" || normalized === "in_progress") {
    return "info";
  }
  return "secondary";
}

function isFailedRunStatus(status: string): boolean {
  const normalized = status.trim().toLowerCase();
  return normalized === "failed" || normalized === "error" || normalized === "denied";
}

function isCompletedRunStatus(status: string): boolean {
  const normalized = status.trim().toLowerCase();
  return (
    normalized === "completed" ||
    normalized === "succeeded" ||
    normalized === "passed" ||
    normalized === "shipped"
  );
}

function formatRunTimestamp(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(parsed);
}

export function FactoryRunsTab({
  runs,
  selectedRunId,
  initialEvidenceByRunId = {},
}: {
  readonly runs: ReadonlyArray<FactoryRunSummary>;
  readonly selectedRunId?: string | undefined;
  readonly initialEvidenceByRunId?: Readonly<Record<string, ReadonlyArray<VerificationArtifact>>>;
}) {
  const gt = useGT();
  const m = useMessages();
  const primaryEnvironmentId = usePrimaryEnvironmentId();

  const [expandedRunIds, setExpandedRunIds] = useState<Readonly<Record<string, boolean>>>(() =>
    selectedRunId ? { [selectedRunId]: true } : {},
  );
  const [evidenceByRunId, setEvidenceByRunId] = useState<
    Readonly<Record<string, EvidenceEntryState>>
  >({});

  const loadEvidence = (runId: string) => {
    setEvidenceByRunId((prev) => ({
      ...prev,
      [runId]: {
        loading: true,
        error: null,
        artifacts: prev[runId]?.artifacts ?? initialEvidenceByRunId[runId] ?? null,
      },
    }));

    void fetchRunEvidence(runId).then(
      (artifacts) => {
        setEvidenceByRunId((prev) => ({
          ...prev,
          [runId]: { loading: false, error: null, artifacts },
        }));
      },
      (error: unknown) => {
        const message =
          error instanceof Error && error.message.trim()
            ? error.message
            : gt`Could not load verification evidence.`;
        setEvidenceByRunId((prev) => ({
          ...prev,
          [runId]: {
            loading: false,
            error: message,
            artifacts: prev[runId]?.artifacts ?? null,
          },
        }));
      },
    );
  };

  const toggleEvidence = (runId: string) => {
    const currentlyExpanded = expandedRunIds[runId] ?? selectedRunId === runId;
    const nextExpanded = !currentlyExpanded;
    setExpandedRunIds((prev) => ({ ...prev, [runId]: nextExpanded }));
    if (nextExpanded) {
      const existing = evidenceByRunId[runId];
      const seeded = initialEvidenceByRunId[runId];
      if (!existing?.loading && existing?.artifacts === undefined && seeded === undefined) {
        loadEvidence(runId);
      }
    }
  };

  if (runs.length === 0) {
    return (
      <div className="flex min-h-64 items-center justify-center rounded-xl border border-dashed border-border p-6">
        <Empty size="compact">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ActivityIcon />
            </EmptyMedia>
            <EmptyTitle>
              <T>No factory runs yet</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>
                Trigger a bot from Bots &amp; VMs or send an inbound webhook to see pipeline runs
                and verification artifacts here.
              </T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {runs.map((run) => {
        const activeStageIndex = Math.max(0, FACTORY_STAGES.indexOf(run.stage));
        const failed = isFailedRunStatus(run.status);
        const completed = isCompletedRunStatus(run.status);
        const threadEnvId = run.environmentId ?? primaryEnvironmentId;
        const expanded = expandedRunIds[run.runId] ?? selectedRunId === run.runId;
        const evidenceState = evidenceByRunId[run.runId];
        const artifacts = evidenceState?.artifacts ?? initialEvidenceByRunId[run.runId] ?? null;
        const evidenceLabel = gt`${plural(
          { count: run.evidenceCount },
          {
            one: part`${{ count: run.evidenceCount }} evidence artifact`,
            other: part`${{ count: run.evidenceCount }} evidence artifacts`,
          },
        )}`;

        return (
          <article
            key={run.runId}
            className={cn(
              "flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-xs",
              selectedRunId === run.runId ? "border-primary" : "border-border",
            )}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-semibold text-base text-foreground">{run.title}</h3>
                  <Badge size="sm" variant={runStatusBadgeVariant(run.status)}>
                    {run.status}
                  </Badge>
                  <Badge size="sm" variant="outline">
                    <code className="font-mono">{run.workflow}</code>
                  </Badge>
                  {run.botId ? (
                    <Badge size="sm" variant="secondary">
                      <code className="font-mono">{run.botId}</code>
                    </Badge>
                  ) : null}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  <T>
                    Run{" "}
                    <code className="font-mono">
                      <Var>{run.runId}</Var>
                    </code>{" "}
                    · Started <Var>{formatRunTimestamp(run.startedAt)}</Var> · Updated{" "}
                    <Var>{formatRunTimestamp(run.updatedAt)}</Var>
                  </T>
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {run.threadId && threadEnvId ? (
                  <Button
                    size="xs"
                    variant="outline"
                    render={
                      <Link
                        to="/$environmentId/$threadId"
                        params={{
                          environmentId: threadEnvId as EnvironmentId,
                          threadId: run.threadId as ThreadId,
                        }}
                      />
                    }
                  >
                    <MessageSquareIcon aria-hidden="true" />
                    <span>
                      <T>Open Thread</T>
                    </span>
                  </Button>
                ) : run.threadId ? (
                  <Badge size="sm" variant="outline">
                    <code className="font-mono">{run.threadId}</code>
                  </Badge>
                ) : null}

                {isSafeExternalHttpUrl(run.prUrl) ? (
                  <Button
                    size="xs"
                    variant="outline"
                    render={<a href={run.prUrl} target="_blank" rel="noreferrer" />}
                  >
                    <PullRequestGlyph.pullRequest aria-hidden="true" />
                    <span>
                      <T>Pull Request</T>
                    </span>
                    <ExternalLinkIcon aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
            </div>

            <ol
              aria-label={gt`Pipeline stages`}
              className="grid grid-cols-2 gap-1.5 sm:grid-cols-6"
            >
              {FACTORY_STAGES.map((stage, index) => {
                const isDone =
                  index < activeStageIndex || (index === activeStageIndex && completed && !failed);
                const isCurrent = index === activeStageIndex && !isDone;
                return (
                  <li
                    key={stage}
                    className={cn(
                      "flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium",
                      isDone && "border-success/30 bg-success/10 text-success-foreground",
                      isCurrent &&
                        !failed &&
                        "border-primary/50 bg-primary/10 text-foreground ring-1 ring-inset ring-primary/30",
                      isCurrent &&
                        failed &&
                        "border-destructive/40 bg-destructive/10 text-destructive-foreground",
                      !isDone && !isCurrent && "border-border bg-muted/30 text-muted-foreground",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        isDone && "bg-success",
                        isCurrent && !failed && "bg-primary",
                        isCurrent && failed && "bg-destructive",
                        !isDone && !isCurrent && "bg-muted-foreground/40",
                      )}
                    />
                    <span className="truncate">{m(FACTORY_STAGE_LABELS[stage])}</span>
                  </li>
                );
              })}
            </ol>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
              <Button
                size="xs"
                variant="ghost"
                aria-expanded={expanded}
                onClick={() => toggleEvidence(run.runId)}
              >
                {expanded ? (
                  <ChevronDownIcon aria-hidden="true" />
                ) : (
                  <ChevronRightIcon aria-hidden="true" />
                )}
                <FileSearchIcon aria-hidden="true" />
                <span>
                  <T>Verification Evidence</T>
                </span>
                <Badge size="sm" variant="secondary">
                  {run.evidenceCount}
                </Badge>
              </Button>
              <span className="text-xs text-muted-foreground">{evidenceLabel}</span>
            </div>

            {expanded ? (
              <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/20 p-3">
                {evidenceState?.loading ? (
                  <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
                    <Spinner size="sm" />
                    <span>
                      <T>Loading verification artifacts...</T>
                    </span>
                  </div>
                ) : evidenceState?.error ? (
                  <Alert size="compact" variant="error">
                    <AlertDescription>{evidenceState.error}</AlertDescription>
                  </Alert>
                ) : artifacts === null || artifacts.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    <T>No verification artifacts recorded for this run yet.</T>
                  </p>
                ) : (
                  artifacts.map((artifact) => (
                    <div
                      key={artifact.id}
                      className="flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge size="sm" variant={artifact.passed ? "success" : "error"}>
                            {artifact.passed ? <T>Passed</T> : <T>Failed</T>}
                          </Badge>
                          <span className="text-sm font-medium text-foreground">
                            {artifact.summary}
                          </span>
                        </div>
                        <span className="text-xs text-muted-foreground">
                          {formatRunTimestamp(artifact.createdAt)}
                        </span>
                      </div>

                      {artifact.checks.length > 0 ? (
                        <ul className="flex flex-col gap-1.5">
                          {artifact.checks.map((check) => (
                            <li
                              key={`${artifact.id}-${check.name}`}
                              className="flex items-start gap-2 text-xs"
                            >
                              {check.passed ? (
                                <CheckCircle2Icon
                                  aria-hidden="true"
                                  className="mt-0.5 size-3.5 shrink-0 text-success"
                                />
                              ) : (
                                <XCircleIcon
                                  aria-hidden="true"
                                  className="mt-0.5 size-3.5 shrink-0 text-destructive"
                                />
                              )}
                              <div className="min-w-0">
                                <code className="font-mono font-medium text-foreground">
                                  {check.name}
                                </code>
                                {check.detail ? (
                                  <span className="ml-2 text-muted-foreground">{check.detail}</span>
                                ) : null}
                              </div>
                            </li>
                          ))}
                        </ul>
                      ) : null}

                      {artifact.logExcerpt ? (
                        <pre className="max-h-48 overflow-auto rounded-md border border-border bg-muted/50 p-2.5 font-mono text-xs whitespace-pre-wrap text-foreground">
                          <code>{artifact.logExcerpt}</code>
                        </pre>
                      ) : null}

                      {artifact.screenshotPaths.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                            <ImageIcon aria-hidden="true" className="size-3.5" />
                            <span>
                              <T>Screenshots:</T>
                            </span>
                          </span>
                          {artifact.screenshotPaths.map((shot) =>
                            isSafeExternalHttpUrl(shot) ? (
                              <Button
                                key={shot}
                                size="xs"
                                variant="outline"
                                render={<a href={shot} target="_blank" rel="noreferrer" />}
                              >
                                <code className="font-mono">{shot}</code>
                                <ExternalLinkIcon aria-hidden="true" />
                              </Button>
                            ) : (
                              <code
                                key={shot}
                                className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-xs text-foreground"
                              >
                                {shot}
                              </code>
                            ),
                          )}
                        </div>
                      ) : null}
                    </div>
                  ))
                )}
              </div>
            ) : null}
          </article>
        );
      })}
    </div>
  );
}
