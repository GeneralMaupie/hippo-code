import type { FactoryBlueprintSummary, TrustLevel } from "@hippo/factory/contracts";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, CopyIcon, LayersIcon, WebhookIcon } from "lucide-react";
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
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Switch } from "../../components/ui/switch";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import {
  FACTORY_STAGE_LABELS,
  TRUST_LEVEL_OPTIONS,
  resolvePublicHref,
  trustLevelBadgeVariant,
} from "./factoryApi";

export function BlueprintsTab({
  blueprints,
  publicUrl,
  busyNames,
  onUpdateBlueprint,
}: {
  readonly blueprints: ReadonlyArray<FactoryBlueprintSummary>;
  readonly publicUrl?: string | undefined;
  readonly busyNames: ReadonlySet<string>;
  readonly onUpdateBlueprint: (name: string, enabled: boolean, trustLevel: TrustLevel) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const { copyToClipboard, isCopied } = useCopyToClipboard<string>({
    onCopy: (key) => {
      setCopiedKey(key);
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: gt`Webhook URL copied`,
        }),
      );
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy webhook URL`,
          description: error.message,
        }),
      );
    },
  });

  if (blueprints.length === 0) {
    return (
      <div className="flex min-h-64 items-center justify-center rounded-xl border border-dashed border-border p-6">
        <Empty size="compact">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LayersIcon />
            </EmptyMedia>
            <EmptyTitle>
              <T>No blueprints found</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>
                Starter Poteto and GrokBot factory blueprints will appear here once loaded by the
                server.
              </T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {blueprints.map((blueprint) => {
        const isBusy = busyNames.has(blueprint.name);
        const trustOption = TRUST_LEVEL_OPTIONS.find(
          (option) => option.value === blueprint.trustLevel,
        );

        return (
          <article
            key={blueprint.name}
            className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-xs"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-semibold text-base text-foreground">{blueprint.title}</h3>
                  <Badge size="sm" variant="outline">
                    {m(FACTORY_STAGE_LABELS[blueprint.stage])}
                  </Badge>
                  <Badge size="sm" variant={trustLevelBadgeVariant(blueprint.trustLevel)}>
                    {trustOption ? m(trustOption.label) : blueprint.trustLevel}
                  </Badge>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  <code className="font-mono">{blueprint.name}</code>
                  <span aria-hidden="true"> · </span>
                  <code className="font-mono">{blueprint.fileName}</code>
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <span className="text-xs text-muted-foreground">
                  {blueprint.enabled ? <T>Enabled</T> : <T>Disabled</T>}
                </span>
                <Switch
                  aria-label={gt`Toggle blueprint ${{ title: blueprint.title }}`}
                  checked={blueprint.enabled}
                  disabled={isBusy}
                  onCheckedChange={(checked) =>
                    onUpdateBlueprint(blueprint.name, Boolean(checked), blueprint.trustLevel)
                  }
                />
              </div>
            </div>

            <p className="text-sm text-muted-foreground">{blueprint.description}</p>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-3">
              <span className="text-xs font-medium text-muted-foreground">
                <T>Trust Level</T>
              </span>
              <div className="w-48">
                <Select
                  value={blueprint.trustLevel}
                  disabled={isBusy}
                  onValueChange={(value) => {
                    if (value !== null) {
                      onUpdateBlueprint(blueprint.name, blueprint.enabled, value);
                    }
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label={gt`Trust level for ${{ title: blueprint.title }}`}
                  >
                    <SelectValue>
                      {trustOption ? m(trustOption.label) : blueprint.trustLevel}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {TRUST_LEVEL_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {m(option.label)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </div>

            <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/20 p-3">
              <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <WebhookIcon aria-hidden="true" className="size-3.5" />
                <span>
                  <T>Inbound Webhooks</T>
                </span>
              </div>

              {blueprint.webhookUrls.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No inbound webhooks defined for this blueprint.</T>
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {blueprint.webhookUrls.map((hook) => {
                    const resolvedUrl = resolvePublicHref(hook.url, publicUrl);
                    const key = `${blueprint.name}:${hook.name}`;
                    const copied = isCopied && copiedKey === key;

                    return (
                      <div
                        key={key}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-foreground">
                            <code className="font-mono">{hook.name}</code>
                          </div>
                          <code className="block truncate font-mono text-xs text-muted-foreground">
                            {resolvedUrl}
                          </code>
                        </div>
                        <Button
                          size="xs"
                          variant="outline"
                          aria-label={gt`Copy webhook URL for ${{ name: hook.name }}`}
                          onClick={() => copyToClipboard(resolvedUrl, key)}
                        >
                          {copied ? (
                            <CheckIcon aria-hidden="true" />
                          ) : (
                            <CopyIcon aria-hidden="true" />
                          )}
                          <span>{copied ? <T>Copied</T> : <T>Copy</T>}</span>
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}
