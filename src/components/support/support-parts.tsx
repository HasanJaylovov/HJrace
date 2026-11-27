"use client";

import React, { useState } from "react";
import { Button, type ButtonSize } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/icons";
import { cx } from "@/components/ui/styles";
import { withBasePath } from "@/lib/base-path";
import type { SupportLink } from "@/lib/modder-support";
import { SUPPORT_URL } from "@/lib/site";
import { useStoreBuild } from "@/lib/use-store-build";

/**
 * My own tip link, the page's one main action. Never in the Android app, which leaves payment links out for Google
 * Play's rules (store-mode.ts), as the modders' buttons do.
 */
export function CoffeeButton({ size = "lg", block, className }: { size?: ButtonSize; block?: boolean; className?: string }) {
  const store = useStoreBuild();
  if (store) return null;
  return (
    <Button
      href={SUPPORT_URL}
      target="_blank"
      rel="noopener"
      variant="primary"
      size={size}
      block={block}
      icon={<Icon name="support" />}
      className={className}
    >
      Buy me a coffee
    </Button>
  );
}

/** Rendered only outside the Android app: the lines around a tip link that read wrong without one */
export function OutsideStore({ children }: { children: React.ReactNode }) {
  return useStoreBuild() ? null : <>{children}</>;
}

/**
 * The header's way back into the game: secondary, so the coffee stays the page's one main action (DESIGN.md), and
 * primary in the Android app, where the page has no coffee
 */
export function PlayLink() {
  const store = useStoreBuild();
  return (
    <Button href={withBasePath("/play")} native variant={store ? "primary" : "secondary"} size="md" icon={<Icon name="drive" />}>
      Play now
    </Button>
  );
}

/**
 * A modder's name, linked to their page. In the Android app a name whose page is their donation page stays plain
 * text, as on the home page's About.
 */
export function ModderName({
  name,
  url,
  support,
  className,
  plainClassName = "self-start text-lc-chalk",
}: {
  name: string;
  url: string;
  support?: SupportLink;
  /** The link's look */
  className?: string;
  /** The look as plain text (no underline) */
  plainClassName?: string;
}) {
  const store = useStoreBuild();
  if (store && support && url === support.url) return <span className={plainClassName}>{name}</span>;
  return (
    <a href={url} target="_blank" rel="noopener" className={className}>
      {name}
    </a>
  );
}

/**
 * A picture of a modder's work; a missing file (not uploaded yet) leaves the frame empty instead of broken. Without a
 * picture, `icon` says what they made (a tyre, a sound).
 */
export function ModderPicture({ src, icon, className }: { src: string | null; icon?: IconName; className?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className={cx("flex items-center justify-center overflow-hidden bg-lc-well text-lc-dim", className)}>
      {src && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element -- a static export serves pictures as they are
        <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} className="size-full object-cover" />
      ) : icon ? (
        <Icon name={icon} size="lg" />
      ) : null}
    </div>
  );
}
