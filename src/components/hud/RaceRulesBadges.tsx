"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { Badge } from "@/components/ui/Badge";
import type { RaceRulesSummary } from "@/lib/sim/race-entry";

/**
 * What a race holds every car to, as badges: TC and ABS, realism, the setup, the track (playtest 2 Dec 2026, #7). The
 * Races card shows them before and after entering; the banner on the grid shows them again while the lights wait, so
 * TC and ABS going off is never a surprise
 */
export const RaceRulesBadges: React.FC<{ rules: RaceRulesSummary; className?: string }> = ({ rules, className = "" }) => {
  const tx = useTranslations("hud.raceRules");
  return (
    <ul className={`m-0 flex list-none flex-wrap gap-1.5 p-0 ${className}`} aria-label={tx("region")}>
      <li>
        <Badge tone={rules.assists === "pro" ? "warn" : "neutral"} variant="soft">
          {tx("aids", { assists: rules.assists })}
        </Badge>
      </li>
      <li>
        <Badge tone="neutral" variant="soft">
          {tx("realism", { realism: rules.realism })}
        </Badge>
      </li>
      <li>
        <Badge tone="neutral" variant="soft">
          {tx(rules.ownSetup ? "ownSetup" : "fixedSetup")}
        </Badge>
      </li>
      {rules.dry ? (
        <li>
          <Badge tone="neutral" variant="soft">
            {tx("dry")}
          </Badge>
        </li>
      ) : null}
    </ul>
  );
};

/** On the grid until the lights: the race's rules in one banner at the top */
export const RaceRulesBanner: React.FC<{ rules: RaceRulesSummary }> = ({ rules }) => {
  const tx = useTranslations("hud.raceRules");
  return (
    <div className="lc-toast-in flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lc-tile border border-lc-line bg-lc-carbon/95 px-4 py-2.5 text-[13px] leading-snug font-semibold text-lc-chalk shadow-lc-pop">
      <span>{tx("region")}</span>
      <RaceRulesBadges rules={rules} />
    </div>
  );
};
