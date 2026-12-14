import type {
  BotSpec,
  FactoryBlueprintSummary,
  FactoryRunSummary,
  HippoBotWithVm,
  HippoHealthStatus,
  PendingApproval,
  TrustLevel,
  VerificationArtifact,
} from "@hippo/factory/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ActivityIcon,
  BotIcon,
  LayersIcon,
  PlusIcon,
  ServerIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { SidebarInset } from "../../components/ui/sidebar";
import { Spinner } from "../../components/ui/spinner";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbText,
} from "../../components/WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { HippoWordmark } from "../brand/HippoWordmark";
import { ApprovalsInboxTab } from "./ApprovalsInboxTab";
import { BlueprintsTab } from "./BlueprintsTab";
import { BotCard } from "./BotCard";
import { BotEditorDialog } from "./BotEditorDialog";
import { ConnectHostDialog } from "./ConnectHostDialog";
import { FactoryRunsTab } from "./FactoryRunsTab";
import {
  createFactoryBot,
  deleteFactoryBot,
  fetchFactoryApprovals,
  fetchFactoryBlueprints,
  fetchFactoryBots,
  fetchFactoryHealth,
  fetchFactoryRuns,
  fetchRunEvidence,
  resolveFactoryApproval,
  runFactoryBot,
  startFactoryBotVm,
  stopFactoryBotVm,
  toggleFactoryBlueprint,
  updateFactoryBot,
} from "./factoryApi";

export type FactoryTab = "bots" | "runs" | "approvals" | "blueprints";

export interface FactorySearch {
  readonly tab?: FactoryTab | undefined;
  readonly bot?: string | undefined;
  readonly run?: string | undefined;
  readonly connect?: boolean | undefined;
}

interface LoadedSnapshot {
  readonly health: HippoHealthStatus | null;
  readonly bots: ReadonlyArray<HippoBotWithVm>;
  readonly runs: ReadonlyArray<FactoryRunSummary>;
  readonly approvals: ReadonlyArray<PendingApproval>;
  readonly blueprints: ReadonlyArray<FactoryBlueprintSummary>;
  readonly evidenceByRunId: Readonly<Record<string, ReadonlyArray<VerificationArtifact>>>;
  readonly error: string | null;
}

function settledErrorMessage(result: PromiseSettledResult<unknown>): string | null {
  if (result.status !== "rejected") return null;
  const reason = result.reason;
  if (reason instanceof Error && reason.message.trim()) return reason.message;
  return null;
}

async function loadFactorySnapshot(
  signal: AbortSignal | undefined,
  selectedRunId: string | undefined,
): Promise<LoadedSnapshot> {
  const [healthRes, botsRes, runsRes, approvalsRes, blueprintsRes, evidenceRes] =
    await Promise.allSettled([
      fetchFactoryHealth(signal),
      fetchFactoryBots(signal),
      fetchFactoryRuns(signal),
      fetchFactoryApprovals(signal),
      fetchFactoryBlueprints(signal),
      selectedRunId ? fetchRunEvidence(selectedRunId, signal) : Promise.resolve(null),
    ]);

  const firstError =
    settledErrorMessage(botsRes) ??
    settledErrorMessage(runsRes) ??
    settledErrorMessage(approvalsRes) ??
    settledErrorMessage(blueprintsRes) ??
    settledErrorMessage(healthRes);

  const evidenceByRunId: Record<string, ReadonlyArray<VerificationArtifact>> = {};
  if (selectedRunId && evidenceRes.status === "fulfilled" && evidenceRes.value !== null) {
    evidenceByRunId[selectedRunId] = evidenceRes.value;
  }

  return {
    health: healthRes.status === "fulfilled" ? healthRes.value : null,
    bots: botsRes.status === "fulfilled" ? botsRes.value : [],
    runs: runsRes.status === "fulfilled" ? runsRes.value : [],
    approvals: approvalsRes.status === "fulfilled" ? approvalsRes.value : [],
    blueprints: blueprintsRes.status === "fulfilled" ? blueprintsRes.value : [],
    evidenceByRunId,
    error: firstError,
  };
}

export function FactoryPage({ search = {} }: { readonly search?: FactorySearch } = {}) {
  const gt = useGT();
  const navigate = useNavigate();

  const activeTab: FactoryTab = search.tab ?? "bots";
  const connectOpen = search.connect === true;

  const [health, setHealth] = useState<HippoHealthStatus | null>(null);
  const [bots, setBots] = useState<ReadonlyArray<HippoBotWithVm>>([]);
  const [runs, setRuns] = useState<ReadonlyArray<FactoryRunSummary>>([]);
  const [approvals, setApprovals] = useState<ReadonlyArray<PendingApproval>>([]);
  const [blueprints, setBlueprints] = useState<ReadonlyArray<FactoryBlueprintSummary>>([]);
  const [initialEvidenceByRunId, setInitialEvidenceByRunId] = useState<
    Readonly<Record<string, ReadonlyArray<VerificationArtifact>>>
  >({});

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [busyBots, setBusyBots] = useState<Readonly<Record<string, string>>>({});
  const [resolvingApprovals, setResolvingApprovals] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [busyBlueprints, setBusyBlueprints] = useState<ReadonlySet<string>>(() => new Set());

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingBot, setEditingBot] = useState<BotSpec | null>(null);
  const [savingBot, setSavingBot] = useState(false);

  const updateSearch = (next: FactorySearch, replace = true) => {
    void navigate({
      to: "/factory" as never,
      search: next as never,
      replace,
    });
  };

  const setActiveTab = (tab: FactoryTab) => {
    updateSearch(
      {
        tab,
        ...(tab === "bots" && search.bot ? { bot: search.bot } : {}),
        ...(tab === "runs" && search.run ? { run: search.run } : {}),
        ...(search.connect ? { connect: true } : {}),
      },
      false,
    );
  };

  const setConnectOpen = (open: boolean) => {
    updateSearch({
      ...(search.tab ? { tab: search.tab } : {}),
      ...(search.bot ? { bot: search.bot } : {}),
      ...(search.run ? { run: search.run } : {}),
      ...(open ? { connect: true } : {}),
    });
  };

  const applySnapshot = (snapshot: LoadedSnapshot) => {
    if (snapshot.health !== null) setHealth(snapshot.health);
    setBots(snapshot.bots);
    setRuns(snapshot.runs);
    setApprovals(snapshot.approvals);
    setBlueprints(snapshot.blueprints);
    if (Object.keys(snapshot.evidenceByRunId).length > 0) {
      setInitialEvidenceByRunId((prev) => ({ ...prev, ...snapshot.evidenceByRunId }));
    }
    setLoadError(snapshot.error);
  };

  const refreshAll = (isInitial = false) => {
    if (!isInitial) setRefreshing(true);
    void loadFactorySnapshot(undefined, search.run).then(
      (snapshot) => {
        applySnapshot(snapshot);
        setLoading(false);
        setRefreshing(false);
      },
      (error: unknown) => {
        const message =
          error instanceof Error && error.message.trim()
            ? error.message
            : gt`Unable to reach the Hippo Factory API.`;
        setLoadError(message);
        setLoading(false);
        setRefreshing(false);
      },
    );
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads initial Hippo Factory resources from the primary server when mounted
  useEffect(() => {
    const controller = new AbortController();
    void loadFactorySnapshot(controller.signal, search.run).then(
      (snapshot) => {
        if (controller.signal.aborted) return;
        if (snapshot.health !== null) setHealth(snapshot.health);
        setBots(snapshot.bots);
        setRuns(snapshot.runs);
        setApprovals(snapshot.approvals);
        setBlueprints(snapshot.blueprints);
        if (Object.keys(snapshot.evidenceByRunId).length > 0) {
          setInitialEvidenceByRunId((prev) => ({ ...prev, ...snapshot.evidenceByRunId }));
        }
        setLoadError(snapshot.error);
        setLoading(false);
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const message =
          error instanceof Error && error.message.trim()
            ? error.message
            : gt`Unable to reach the Hippo Factory API.`;
        setLoadError(message);
        setLoading(false);
      },
    );
    return () => controller.abort();
  }, [search.run, gt]);

  const setBotBusy = (botId: string, action: string | null) => {
    setBusyBots((prev) => {
      if (action === null) {
        const next = { ...prev };
        delete next[botId];
        return next;
      }
      return { ...prev, [botId]: action };
    });
  };

  const handleToggleBotEnabled = (bot: BotSpec, enabled: boolean) => {
    setBotBusy(bot.id, "toggle");
    void updateFactoryBot({ ...bot, enabled }).then(
      (updated) => {
        setBots((prev) => prev.map((entry) => (entry.bot.id === bot.id ? updated : entry)));
        setBotBusy(bot.id, null);
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: enabled ? gt`${{ name: bot.name }} enabled` : gt`${{ name: bot.name }} paused`,
          }),
        );
      },
      (error: unknown) => {
        setBotBusy(bot.id, null);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not update ${{ name: bot.name }}`,
            description: error instanceof Error ? error.message : gt`An error occurred.`,
          }),
        );
      },
    );
  };

  const handleStartVm = (botId: string) => {
    setBotBusy(botId, "start-vm");
    void startFactoryBotVm(botId).then(
      (vm) => {
        setBots((prev) => prev.map((entry) => (entry.bot.id === botId ? { ...entry, vm } : entry)));
        setBotBusy(botId, null);
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: gt`Bot VM started`,
          }),
        );
      },
      (error: unknown) => {
        setBotBusy(botId, null);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not start bot VM`,
            description: error instanceof Error ? error.message : gt`An error occurred.`,
          }),
        );
      },
    );
  };

  const handleStopVm = (botId: string) => {
    setBotBusy(botId, "stop-vm");
    void stopFactoryBotVm(botId).then(
      (vm) => {
        setBots((prev) => prev.map((entry) => (entry.bot.id === botId ? { ...entry, vm } : entry)));
        setBotBusy(botId, null);
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title: gt`Bot VM stopped`,
          }),
        );
      },
      (error: unknown) => {
        setBotBusy(botId, null);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not stop bot VM`,
            description: error instanceof Error ? error.message : gt`An error occurred.`,
          }),
        );
      },
    );
  };

  const handleRunNow = (bot: BotSpec) => {
    setBotBusy(bot.id, "run");
    void runFactoryBot(bot.id).then(
      (result) => {
        setBotBusy(bot.id, null);
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: gt`Started run for ${{ name: bot.name }}`,
            ...(result.runId ? { description: result.runId } : {}),
          }),
        );
        refreshAll(false);
      },
      (error: unknown) => {
        setBotBusy(bot.id, null);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not trigger run for ${{ name: bot.name }}`,
            description: error instanceof Error ? error.message : gt`An error occurred.`,
          }),
        );
      },
    );
  };

  const handleSaveBot = (bot: BotSpec, isCreating: boolean): Promise<void> => {
    setSavingBot(true);
    const request = isCreating ? createFactoryBot(bot) : updateFactoryBot(bot);
    return request.then(
      (saved) => {
        setBots((prev) => {
          const exists = prev.some((entry) => entry.bot.id === saved.bot.id);
          return exists
            ? prev.map((entry) => (entry.bot.id === saved.bot.id ? saved : entry))
            : [saved, ...prev];
        });
        setSavingBot(false);
        setEditorOpen(false);
        setEditingBot(null);
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: isCreating
              ? gt`Created ${{ name: bot.name }}`
              : gt`Updated ${{ name: bot.name }}`,
          }),
        );
      },
      (error: unknown) => {
        setSavingBot(false);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not save bot`,
            description: error instanceof Error ? error.message : gt`An error occurred.`,
          }),
        );
      },
    );
  };

  const handleDeleteBot = (botId: string): Promise<void> => {
    setSavingBot(true);
    return deleteFactoryBot(botId).then(
      () => {
        setBots((prev) => prev.filter((entry) => entry.bot.id !== botId));
        setSavingBot(false);
        setEditorOpen(false);
        setEditingBot(null);
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title: gt`Bot deleted`,
          }),
        );
      },
      (error: unknown) => {
        setSavingBot(false);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not delete bot`,
            description: error instanceof Error ? error.message : gt`An error occurred.`,
          }),
        );
      },
    );
  };

  const handleResolveApproval = (
    approvalId: string,
    decision: "approved" | "denied",
    note?: string,
  ) => {
    setResolvingApprovals((prev) => new Set(prev).add(approvalId));
    void resolveFactoryApproval(approvalId, note ? { decision, note } : { decision }).then(
      (updated) => {
        setApprovals((prev) =>
          prev.map((approval) => (approval.id === approvalId ? updated : approval)),
        );
        setResolvingApprovals((prev) => {
          const next = new Set(prev);
          next.delete(approvalId);
          return next;
        });
        toastManager.add(
          stackedThreadToast({
            type: decision === "approved" ? "success" : "info",
            title: decision === "approved" ? gt`Approval granted` : gt`Approval denied`,
          }),
        );
      },
      (error: unknown) => {
        setResolvingApprovals((prev) => {
          const next = new Set(prev);
          next.delete(approvalId);
          return next;
        });
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not resolve approval`,
            description: error instanceof Error ? error.message : gt`An error occurred.`,
          }),
        );
      },
    );
  };

  const handleUpdateBlueprint = (name: string, enabled: boolean, trustLevel: TrustLevel) => {
    setBusyBlueprints((prev) => new Set(prev).add(name));
    void toggleFactoryBlueprint(name, { enabled, trustLevel }).then(
      (updated) => {
        setBlueprints((prev) =>
          prev.map((blueprint) => (blueprint.name === name ? updated : blueprint)),
        );
        setBusyBlueprints((prev) => {
          const next = new Set(prev);
          next.delete(name);
          return next;
        });
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: gt`Blueprint updated`,
          }),
        );
      },
      (error: unknown) => {
        setBusyBlueprints((prev) => {
          const next = new Set(prev);
          next.delete(name);
          return next;
        });
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not update blueprint`,
            description: error instanceof Error ? error.message : gt`An error occurred.`,
          }),
        );
      },
    );
  };

  const pendingApprovalsCount = approvals.filter((item) => item.status === "pending").length;

  return (
    <SidebarInset
      {...workspaceAreaProps("factory", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Factory breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <span className="flex items-center gap-2">
                <HippoWordmark aria-hidden="true" className="h-[1cap] w-auto shrink-0" />
                <h1 className="truncate">
                  <WorkspaceBreadcrumbText>
                    <T>Factory</T>
                  </WorkspaceBreadcrumbText>
                </h1>
              </span>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>

          {health ? (
            <Badge size="sm" variant={health.ok ? "success" : "warning"}>
              <code className="font-mono">{`v${health.version}`}</code>
            </Badge>
          ) : null}

          <Button
            size="sm"
            variant="ghost"
            aria-label={gt`Refresh factory status`}
            disabled={loading || refreshing}
            onClick={() => refreshAll(false)}
          >
            <RefreshIcon refreshing={refreshing} />
            <span className="hidden sm:inline">
              <T>Refresh</T>
            </span>
          </Button>

          <Button size="sm" variant="outline" onClick={() => setConnectOpen(true)}>
            <ServerIcon aria-hidden="true" />
            <span className="hidden sm:inline">
              <T>Connect a Host</T>
            </span>
          </Button>

          <Button
            size="sm"
            variant="default"
            onClick={() => {
              setEditingBot(null);
              setEditorOpen(true);
            }}
          >
            <PlusIcon aria-hidden="true" />
            <span className="hidden sm:inline">
              <T>New Bot</T>
            </span>
          </Button>
        </WorkspacePageHeader>

        <nav
          aria-label={gt`Factory sections`}
          className="flex flex-wrap items-center gap-1.5 border-b border-border bg-background px-(--workspace-gutter-start) py-2"
        >
          <Button
            size="sm"
            variant={activeTab === "bots" ? "secondary" : "ghost"}
            onClick={() => setActiveTab("bots")}
          >
            <BotIcon aria-hidden="true" />
            <span>
              <T>Bots &amp; VMs</T>
            </span>
            <Badge size="sm" variant="outline">
              {bots.length}
            </Badge>
          </Button>

          <Button
            size="sm"
            variant={activeTab === "runs" ? "secondary" : "ghost"}
            onClick={() => setActiveTab("runs")}
          >
            <ActivityIcon aria-hidden="true" />
            <span>
              <T>Factory Runs</T>
            </span>
            <Badge size="sm" variant="outline">
              {runs.length}
            </Badge>
          </Button>

          <Button
            size="sm"
            variant={activeTab === "approvals" ? "secondary" : "ghost"}
            onClick={() => setActiveTab("approvals")}
          >
            <ShieldAlertIcon aria-hidden="true" />
            <span>
              <T>Approvals</T>
            </span>
            <Badge size="sm" variant={pendingApprovalsCount > 0 ? "warning" : "outline"}>
              {pendingApprovalsCount}
            </Badge>
          </Button>

          <Button
            size="sm"
            variant={activeTab === "blueprints" ? "secondary" : "ghost"}
            onClick={() => setActiveTab("blueprints")}
          >
            <LayersIcon aria-hidden="true" />
            <span>
              <T>Blueprints &amp; Webhooks</T>
            </span>
            <Badge size="sm" variant="outline">
              {blueprints.length}
            </Badge>
          </Button>
        </nav>

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <WorkspacePageContainer width="expanded">
            {loadError ? (
              <Alert variant="error">
                <AlertTitle>
                  <T>Factory backend notice</T>
                </AlertTitle>
                <AlertDescription>{loadError}</AlertDescription>
                <AlertAction>
                  <Button size="xs" variant="outline" onClick={() => refreshAll(false)}>
                    <T>Retry</T>
                  </Button>
                </AlertAction>
              </Alert>
            ) : null}

            {loading ? (
              <div className="flex min-h-64 items-center justify-center gap-2 text-sm text-muted-foreground">
                <Spinner size="md" />
                <span>
                  <T>Loading Hippo Factory...</T>
                </span>
              </div>
            ) : activeTab === "bots" ? (
              bots.length === 0 ? (
                <div className="flex min-h-64 items-center justify-center rounded-xl border border-dashed border-border p-6">
                  <Empty size="compact">
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <BotIcon />
                      </EmptyMedia>
                      <EmptyTitle>
                        <T>No factory bots configured</T>
                      </EmptyTitle>
                      <EmptyDescription>
                        <T>
                          Create an autonomous bot with an isolated VM and trust level, or connect a
                          remote host to scale out worker capacity.
                        </T>
                      </EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <Button
                          size="sm"
                          variant="default"
                          onClick={() => {
                            setEditingBot(null);
                            setEditorOpen(true);
                          }}
                        >
                          <PlusIcon aria-hidden="true" />
                          <span>
                            <T>Create Bot</T>
                          </span>
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setConnectOpen(true)}>
                          <ServerIcon aria-hidden="true" />
                          <span>
                            <T>Connect a Host</T>
                          </span>
                        </Button>
                      </div>
                    </EmptyContent>
                  </Empty>
                </div>
              ) : (
                <div className={cn("grid grid-cols-1 gap-4 lg:grid-cols-2")}>
                  {bots.map((entry) => (
                    <BotCard
                      key={entry.bot.id}
                      entry={entry}
                      highlighted={search.bot === entry.bot.id}
                      busyAction={busyBots[entry.bot.id] ?? null}
                      onToggleEnabled={handleToggleBotEnabled}
                      onStartVm={handleStartVm}
                      onStopVm={handleStopVm}
                      onRunNow={handleRunNow}
                      onEdit={(bot) => {
                        setEditingBot(bot);
                        setEditorOpen(true);
                      }}
                    />
                  ))}
                </div>
              )
            ) : activeTab === "runs" ? (
              <FactoryRunsTab
                runs={runs}
                selectedRunId={search.run}
                initialEvidenceByRunId={initialEvidenceByRunId}
              />
            ) : activeTab === "approvals" ? (
              <ApprovalsInboxTab
                approvals={approvals}
                bots={bots}
                resolvingIds={resolvingApprovals}
                onResolve={handleResolveApproval}
              />
            ) : (
              <BlueprintsTab
                blueprints={blueprints}
                publicUrl={health?.publicUrl}
                busyNames={busyBlueprints}
                onUpdateBlueprint={handleUpdateBlueprint}
              />
            )}
          </WorkspacePageContainer>
        </div>
      </div>

      <BotEditorDialog
        open={editorOpen}
        bot={editingBot}
        saving={savingBot}
        onOpenChange={(open) => {
          setEditorOpen(open);
          if (!open) setEditingBot(null);
        }}
        onSave={handleSaveBot}
        onDelete={handleDeleteBot}
      />

      <ConnectHostDialog
        open={connectOpen}
        onOpenChange={setConnectOpen}
        publicUrlHint={health?.publicUrl}
      />
    </SidebarInset>
  );
}
