import type { HippoBotWithVm, PendingApproval } from "@hippo/factory/contracts";
import { Link } from "@tanstack/react-router";
import { T, Var, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  ExternalLinkIcon,
  GlobeIcon,
  InboxIcon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { Input } from "../../components/ui/input";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import {
  APPROVAL_KIND_LABELS,
  APPROVAL_STATUS_LABELS,
  approvalKindBadgeVariant,
  approvalStatusBadgeVariant,
  isSafeExternalHttpUrl,
  resolveVmBrowserUrl,
} from "./factoryApi";

function formatApprovalTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(parsed);
}

export function ApprovalsInboxTab({
  approvals,
  bots,
  resolvingIds,
  onResolve,
}: {
  readonly approvals: ReadonlyArray<PendingApproval>;
  readonly bots: ReadonlyArray<HippoBotWithVm>;
  readonly resolvingIds: ReadonlySet<string>;
  readonly onResolve: (approvalId: string, decision: "approved" | "denied", note?: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [scope, setScope] = useState<"pending" | "all">("pending");
  const [notesById, setNotesById] = useState<Readonly<Record<string, string>>>({});
  const [expandedPayloadIds, setExpandedPayloadIds] = useState<Readonly<Record<string, boolean>>>(
    {},
  );

  const visibleApprovals =
    scope === "pending" ? approvals.filter((approval) => approval.status === "pending") : approvals;

  const botsById = new Map<string, HippoBotWithVm>(bots.map((entry) => [entry.bot.id, entry]));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToggleGroup
          aria-label={gt`Filter approvals`}
          size="sm"
          value={[scope]}
          onValueChange={(next) => {
            if (next[0] === "pending" || next[0] === "all") setScope(next[0]);
          }}
        >
          <Toggle value="pending">
            <T>Pending</T>
          </Toggle>
          <Toggle value="all">
            <T>All</T>
          </Toggle>
        </ToggleGroup>
      </div>

      {visibleApprovals.length === 0 ? (
        <div className="flex min-h-64 items-center justify-center rounded-xl border border-dashed border-border p-6">
          <Empty size="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <InboxIcon />
              </EmptyMedia>
              <EmptyTitle>
                {scope === "pending" ? <T>No pending approvals</T> : <T>No approvals recorded</T>}
              </EmptyTitle>
              <EmptyDescription>
                <T>
                  Guard rules, workflow proposals, and VM browser takeover requests appear here when
                  a bot asks for human sign-off.
                </T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {visibleApprovals.map((approval) => {
            const isPending = approval.status === "pending";
            const isBusy = resolvingIds.has(approval.id);
            const matchedBot = approval.botId ? botsById.get(approval.botId) : undefined;
            const browserUrl = isSafeExternalHttpUrl(approval.takeoverUrl)
              ? approval.takeoverUrl
              : resolveVmBrowserUrl(matchedBot?.vm);
            const note = notesById[approval.id] ?? "";
            const showPayload = expandedPayloadIds[approval.id] === true;

            return (
              <article
                key={approval.id}
                className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <ShieldAlertIcon
                        aria-hidden="true"
                        className="size-4 shrink-0 text-warning"
                      />
                      <h3 className="font-semibold text-base text-foreground">
                        {approval.summary}
                      </h3>
                      <Badge size="sm" variant={approvalKindBadgeVariant(approval.kind)}>
                        {m(APPROVAL_KIND_LABELS[approval.kind])}
                      </Badge>
                      <Badge size="sm" variant={approvalStatusBadgeVariant(approval.status)}>
                        {m(APPROVAL_STATUS_LABELS[approval.status])}
                      </Badge>
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">{approval.reason}</p>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatApprovalTime(approval.createdAt)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span>
                    <T>
                      Action:{" "}
                      <code className="font-mono text-foreground">
                        <Var>{approval.action}</Var>
                      </code>
                    </T>
                  </span>
                  <span>
                    <T>
                      Target:{" "}
                      <code className="font-mono text-foreground">
                        <Var>{approval.target}</Var>
                      </code>
                    </T>
                  </span>
                  {approval.botId ? (
                    <span>
                      <T>
                        Bot:{" "}
                        <code className="font-mono text-foreground">
                          <Var>{approval.botId}</Var>
                        </code>
                      </T>
                    </span>
                  ) : null}
                  {approval.runId ? (
                    <span>
                      <T>
                        Run:{" "}
                        <code className="font-mono text-foreground">
                          <Var>{approval.runId}</Var>
                        </code>
                      </T>
                    </span>
                  ) : null}
                </div>

                {approval.payload !== undefined ? (
                  <div>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        setExpandedPayloadIds((prev) => ({
                          ...prev,
                          [approval.id]: !showPayload,
                        }))
                      }
                    >
                      {showPayload ? <T>Hide details</T> : <T>Show details</T>}
                    </Button>
                    {showPayload ? (
                      <pre className="mt-2 max-h-48 overflow-auto rounded-md border border-border bg-muted/50 p-2.5 font-mono text-xs whitespace-pre-wrap text-foreground">
                        <code>{JSON.stringify(approval.payload, null, 2)}</code>
                      </pre>
                    ) : null}
                  </div>
                ) : null}

                {approval.resolutionNote ? (
                  <p className="rounded-md bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
                    <T>
                      Note: <Var>{approval.resolutionNote}</Var>
                    </T>
                  </p>
                ) : null}

                {isPending ? (
                  <div className="flex flex-col gap-2.5 border-t border-border/60 pt-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 flex-1 sm:max-w-xs">
                      <Input
                        size="sm"
                        aria-label={gt`Resolution note`}
                        placeholder={gt`Optional note for audit log...`}
                        value={note}
                        onValueChange={(value) =>
                          setNotesById((prev) => ({ ...prev, [approval.id]: value }))
                        }
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="default"
                        disabled={isBusy}
                        onClick={() => onResolve(approval.id, "approved", note.trim() || undefined)}
                      >
                        <CheckIcon aria-hidden="true" />
                        <span>
                          <T>Approve</T>
                        </span>
                      </Button>

                      <Button
                        size="sm"
                        variant="destructive-outline"
                        disabled={isBusy}
                        onClick={() => onResolve(approval.id, "denied", note.trim() || undefined)}
                      >
                        <XIcon aria-hidden="true" />
                        <span>
                          <T>Deny</T>
                        </span>
                      </Button>

                      {browserUrl !== null ? (
                        <Button
                          size="sm"
                          variant="outline"
                          render={<a href={browserUrl} target="_blank" rel="noreferrer" />}
                        >
                          <GlobeIcon aria-hidden="true" />
                          <span>
                            <T>Open VM Browser</T>
                          </span>
                          <ExternalLinkIcon aria-hidden="true" />
                        </Button>
                      ) : matchedBot?.vm?.environmentId ? (
                        <Button
                          size="sm"
                          variant="outline"
                          render={<Link to="/settings/connections" />}
                        >
                          <GlobeIcon aria-hidden="true" />
                          <span>
                            <T>Open VM Browser</T>
                          </span>
                        </Button>
                      ) : (
                        <SharedTooltipTrigger
                          label={gt`No active VM browser URL attached to this approval`}
                          render={<span className="inline-flex" />}
                        >
                          <Button size="sm" variant="outline" disabled>
                            <GlobeIcon aria-hidden="true" />
                            <span>
                              <T>Open VM Browser</T>
                            </span>
                          </Button>
                        </SharedTooltipTrigger>
                      )}
                    </div>
                  </div>
                ) : browserUrl !== null ? (
                  <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
                    <Button
                      size="sm"
                      variant="outline"
                      render={<a href={browserUrl} target="_blank" rel="noreferrer" />}
                    >
                      <GlobeIcon aria-hidden="true" />
                      <span>
                        <T>Open VM Browser</T>
                      </span>
                      <ExternalLinkIcon aria-hidden="true" />
                    </Button>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
