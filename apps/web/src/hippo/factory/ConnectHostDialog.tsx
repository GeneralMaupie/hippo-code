import type { HostConnectInfo } from "@hippo/factory/contracts";
import { T, Var, useGT } from "gt-react";
import { CheckIcon, CopyIcon, RefreshCwIcon, ServerIcon, TerminalIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Alert, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Spinner } from "../../components/ui/spinner";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { fetchHostConnectInfo } from "./factoryApi";

function CommandBlock({
  title,
  description,
  command,
  copied,
  copyLabel,
  onCopy,
}: {
  readonly title: string;
  readonly description: string;
  readonly command: string;
  readonly copied: boolean;
  readonly copyLabel: string;
  readonly onCopy: () => void;
}) {
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-border bg-muted/20 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <TerminalIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
            <span>{title}</span>
          </h4>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        <Button size="xs" variant="outline" aria-label={copyLabel} onClick={onCopy}>
          {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
          <span>{copied ? <T>Copied</T> : <T>Copy</T>}</span>
        </Button>
      </div>
      <pre className="overflow-x-auto rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs text-foreground">
        <code>{command}</code>
      </pre>
    </section>
  );
}

export function ConnectHostDialog({
  open,
  onOpenChange,
  publicUrlHint,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly publicUrlHint?: string | undefined;
}) {
  const gt = useGT();
  const [info, setInfo] = useState<HostConnectInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const { copyToClipboard, isCopied } = useCopyToClipboard<string>({
    onCopy: (id) => {
      setCopiedId(id);
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: gt`Command copied to clipboard`,
        }),
      );
    },
    onError: (copyError) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy command`,
          description: copyError.message,
        }),
      );
    },
  });

  const loadConnectInfo = (mintNew = false, signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    void fetchHostConnectInfo(signal ? { mintNew, signal } : { mintNew }).then(
      (result) => {
        if (signal?.aborted) return;
        setInfo(result);
        setLoading(false);
      },
      (err: unknown) => {
        if (signal?.aborted) return;
        const message =
          err instanceof Error && err.message.trim()
            ? err.message
            : gt`Unable to load host pairing commands.`;
        setError(message);
        setLoading(false);
      },
    );
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads host pairing bootstrap commands from the server while this dialog is open
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void fetchHostConnectInfo({ signal: controller.signal }).then(
      (result) => {
        if (controller.signal.aborted) return;
        setInfo(result);
        setError(null);
        setLoading(false);
      },
      (err: unknown) => {
        if (controller.signal.aborted) return;
        const message =
          err instanceof Error && err.message.trim()
            ? err.message
            : gt`Unable to load host pairing commands.`;
        setError(message);
        setLoading(false);
      },
    );
    return () => controller.abort();
  }, [open, gt]);

  const resolvedPublicUrl = info?.publicUrl ?? publicUrlHint;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <ServerIcon aria-hidden="true" className="size-5 text-muted-foreground" />
              <span>
                <T>Connect a Host</T>
              </span>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              Pair a client workstation or attach an extra worker host to this Hippo Factory
              controller with a one-line installer command.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {resolvedPublicUrl ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
              <span className="text-muted-foreground">
                <T>
                  Public controller URL:{" "}
                  <code className="font-mono text-foreground">
                    <Var>{resolvedPublicUrl}</Var>
                  </code>
                </T>
              </span>
              {info?.expiresAt ? (
                <Badge size="sm" variant="outline">
                  <T>
                    Token expires <Var>{new Date(info.expiresAt).toLocaleTimeString()}</Var>
                  </T>
                </Badge>
              ) : null}
            </div>
          ) : null}

          {loading && info === null ? (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
              <Spinner size="sm" />
              <span>
                <T>Generating pairing commands...</T>
              </span>
            </div>
          ) : error ? (
            <Alert variant="error">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : info ? (
            <div className="flex flex-col gap-3">
              <CommandBlock
                title={gt`Pair Client Host (Linux / macOS)`}
                description={gt`Installs the Hippo CLI and pairs this machine as a client.`}
                command={info.clientCommandSh}
                copied={isCopied && copiedId === "client-sh"}
                copyLabel={gt`Copy Linux and macOS client pairing command`}
                onCopy={() => copyToClipboard(info.clientCommandSh, "client-sh")}
              />

              <CommandBlock
                title={gt`Pair Client Host (Windows PowerShell)`}
                description={gt`Installs and pairs on Windows using PowerShell.`}
                command={info.clientCommandPs1}
                copied={isCopied && copiedId === "client-ps1"}
                copyLabel={gt`Copy Windows PowerShell pairing command`}
                onCopy={() => copyToClipboard(info.clientCommandPs1, "client-ps1")}
              />

              <CommandBlock
                title={gt`Connect Extra Worker Host (Linux / macOS)`}
                description={gt`Registers a remote machine as a worker host for bot VMs and runs.`}
                command={info.workerCommandSh}
                copied={isCopied && copiedId === "worker-sh"}
                copyLabel={gt`Copy worker host connect command`}
                onCopy={() => copyToClipboard(info.workerCommandSh, "worker-sh")}
              />

              {info.pairingUrl ? (
                <CommandBlock
                  title={gt`Direct Pairing URL`}
                  description={gt`Open directly in a browser or mobile device to complete pairing.`}
                  command={info.pairingUrl}
                  copied={isCopied && copiedId === "pairing-url"}
                  copyLabel={gt`Copy direct pairing URL`}
                  onCopy={() => copyToClipboard(info.pairingUrl ?? "", "pairing-url")}
                />
              ) : null}
            </div>
          ) : null}
        </DialogPanel>

        <DialogFooter>
          <Button
            size="sm"
            variant="outline"
            disabled={loading}
            onClick={() => loadConnectInfo(true)}
          >
            <RefreshCwIcon aria-hidden="true" />
            <span>
              <T>Regenerate Token</T>
            </span>
          </Button>
          <DialogClose render={<Button size="sm" variant="default" />}>
            <T>Done</T>
          </DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
