import type { BotSpec, HippoBotWithVm } from "@hippo/factory/contracts";
import { Link } from "@tanstack/react-router";
import { T, Var, plural, part, useGT, useMessages } from "gt-react";
import {
  BotIcon,
  ExternalLinkIcon,
  GlobeIcon,
  PencilIcon,
  PlayIcon,
  ShieldIcon,
  SquareIcon,
  ZapIcon,
} from "lucide-react";

import { Alert, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Switch } from "../../components/ui/switch";
import {
  TRUST_LEVEL_OPTIONS,
  VM_MODE_OPTIONS,
  VM_STATUS_LABELS,
  resolveVmBrowserUrl,
  trustLevelBadgeVariant,
  vmStatusBadgeVariant,
} from "./factoryApi";

export function BotCard({
  entry,
  highlighted = false,
  busyAction,
  onToggleEnabled,
  onStartVm,
  onStopVm,
  onRunNow,
  onEdit,
}: {
  readonly entry: HippoBotWithVm;
  readonly highlighted?: boolean;
  readonly busyAction: string | null;
  readonly onToggleEnabled: (bot: BotSpec, enabled: boolean) => void;
  readonly onStartVm: (botId: string) => void;
  readonly onStopVm: (botId: string) => void;
  readonly onRunNow: (bot: BotSpec) => void;
  readonly onEdit: (bot: BotSpec) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { bot, vm } = entry;
  const vmStatus = vm?.status ?? "stopped";
  const vmRunning = vmStatus === "running";
  const vmBusy = vmStatus === "creating" || vmStatus === "destroying";
  const vmBrowserUrl = resolveVmBrowserUrl(vm);
  const trustOption = TRUST_LEVEL_OPTIONS.find((option) => option.value === bot.trustLevel);
  const vmModeOption = VM_MODE_OPTIONS.find((option) => option.value === bot.vm.mode);
  const guardLabel = gt`${plural(
    { count: bot.guardRules.length },
    {
      one: part`${{ count: bot.guardRules.length }} guard rule`,
      other: part`${{ count: bot.guardRules.length }} guard rules`,
    },
  )}`;
  const triggerLabel = gt`${plural(
    { count: bot.triggers.length },
    {
      one: part`${{ count: bot.triggers.length }} trigger`,
      other: part`${{ count: bot.triggers.length }} triggers`,
    },
  )}`;

  return (
    <article
      className={
        highlighted
          ? "flex flex-col gap-3 rounded-xl border border-primary bg-card p-4 shadow-xs"
          : "flex flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-xs"
      }
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/50 text-foreground">
            {bot.avatar ? (
              <span aria-hidden="true" className="text-base leading-none">
                {bot.avatar}
              </span>
            ) : (
              <BotIcon aria-hidden="true" className="size-4.5" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate font-semibold text-base text-foreground">{bot.name}</h3>
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                {bot.id}
              </code>
            </div>
            <p className="truncate text-xs font-medium text-muted-foreground">{bot.role}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-xs text-muted-foreground">
            {bot.enabled ? <T>Enabled</T> : <T>Paused</T>}
          </span>
          <Switch
            aria-label={gt`Toggle ${{ name: bot.name }}`}
            checked={bot.enabled}
            disabled={busyAction !== null}
            onCheckedChange={(checked) => onToggleEnabled(bot, Boolean(checked))}
          />
        </div>
      </div>

      <p className="text-sm text-muted-foreground">{bot.description}</p>

      <div className="flex flex-wrap items-center gap-1.5">
        <Badge size="sm" variant={trustLevelBadgeVariant(bot.trustLevel)}>
          {trustOption ? m(trustOption.label) : bot.trustLevel}
        </Badge>
        <Badge size="sm" variant="outline">
          {vmModeOption ? m(vmModeOption.label) : bot.vm.mode}
        </Badge>
        <Badge size="sm" variant={vmStatusBadgeVariant(vmStatus)}>
          {m(VM_STATUS_LABELS[vmStatus])}
        </Badge>
        {bot.workflowName ? (
          <Badge size="sm" variant="secondary">
            <code className="font-mono">{bot.workflowName}</code>
          </Badge>
        ) : null}
        <Badge size="sm" variant="outline">
          <code className="font-mono">{bot.modelRouting.default}</code>
        </Badge>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <ShieldIcon aria-hidden="true" className="size-3.5" />
          <span>{guardLabel}</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <ZapIcon aria-hidden="true" className="size-3.5" />
          <span>{triggerLabel}</span>
        </span>
        {bot.skills.length > 0 ? (
          <span className="truncate">
            <T>
              Skills: <Var>{bot.skills.join(", ")}</Var>
            </T>
          </span>
        ) : null}
      </div>

      {vm?.error ? (
        <Alert size="compact" variant="error">
          <AlertDescription>{vm.error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
        {vmRunning ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busyAction !== null || vmBusy}
            onClick={() => onStopVm(bot.id)}
          >
            <SquareIcon aria-hidden="true" />
            <span>{busyAction === "stop-vm" ? <T>Stopping...</T> : <T>Stop VM</T>}</span>
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={busyAction !== null || vmBusy}
            onClick={() => onStartVm(bot.id)}
          >
            <PlayIcon aria-hidden="true" />
            <span>{busyAction === "start-vm" ? <T>Starting...</T> : <T>Start VM</T>}</span>
          </Button>
        )}

        <Button
          size="sm"
          variant="default"
          disabled={!bot.enabled || busyAction !== null}
          onClick={() => onRunNow(bot)}
        >
          <ZapIcon aria-hidden="true" />
          <span>{busyAction === "run" ? <T>Starting run...</T> : <T>Run Now</T>}</span>
        </Button>

        <Button
          size="sm"
          variant="ghost"
          disabled={busyAction !== null}
          onClick={() => onEdit(bot)}
        >
          <PencilIcon aria-hidden="true" />
          <span>
            <T>Edit</T>
          </span>
        </Button>

        {vmBrowserUrl !== null ? (
          <Button
            size="sm"
            variant="outline"
            render={<a href={vmBrowserUrl} target="_blank" rel="noreferrer" />}
          >
            <GlobeIcon aria-hidden="true" />
            <span>
              <T>Open VM Browser (Take Control)</T>
            </span>
            <ExternalLinkIcon aria-hidden="true" />
          </Button>
        ) : vm?.environmentId ? (
          <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
            <GlobeIcon aria-hidden="true" />
            <span>
              <T>Open VM Browser (Take Control)</T>
            </span>
          </Button>
        ) : (
          <SharedTooltipTrigger
            label={gt`Start the VM to open its live browser surface`}
            render={<span className="inline-flex" />}
          >
            <Button size="sm" variant="outline" disabled>
              <GlobeIcon aria-hidden="true" />
              <span>
                <T>Open VM Browser (Take Control)</T>
              </span>
            </Button>
          </SharedTooltipTrigger>
        )}
      </div>
    </article>
  );
}
