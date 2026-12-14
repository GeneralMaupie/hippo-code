import { T } from "gt-react";
import { HIPPO_BRAND } from "../../../../hippo/brand/config.ts";
import { cn } from "~/lib/utils";

import { CommandBlock } from "./CommandBlock";

/**
 * Setup steps for another computer: install `hippo`, then run `command`. Both installers are shown
 * because the browser showing this is often not the computer being set up.
 */
export function InstallT3Commands({
  command,
  className,
}: {
  readonly command: string;
  readonly className?: string;
}) {
  const origin =
    typeof window !== "undefined" && window.location?.origin ? window.location.origin : "";
  const shInstallCommand = origin
    ? `curl -fsSL ${origin}/install/host.sh | sh`
    : `curl -fsSL https://raw.githubusercontent.com/${HIPPO_BRAND.repoSlug}/main/install/host.sh | sh`;
  const psInstallCommand = origin
    ? `irm ${origin}/install/host.ps1 | iex`
    : `irm https://raw.githubusercontent.com/${HIPPO_BRAND.repoSlug}/main/install/host.ps1 | iex`;

  return (
    <div className={cn("space-y-2", className)}>
      <p className="text-xs text-muted-foreground">macOS, Linux</p>
      <CommandBlock command={shInstallCommand} />
      <p className="text-xs text-muted-foreground">Windows (PowerShell)</p>
      <CommandBlock command={psInstallCommand} />
      <p className="text-xs text-muted-foreground">
        <T>Then</T>
      </p>
      <CommandBlock command={command} />
      <p className="text-xs text-muted-foreground">
        <T>
          Skip the install if you already have <code className="font-mono">hippo</code>. If{" "}
          <code className="font-mono">hippo</code> is not found after installing, add the folder the
          installer names to your PATH.
        </T>
      </p>
    </div>
  );
}
