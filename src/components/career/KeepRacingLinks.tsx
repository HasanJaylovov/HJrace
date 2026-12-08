"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import type { CareerKeepRacing } from "./career-screen-types";
import { Button, Well, cx } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { carTitle, trackLabel } from "./career-ui";
import type { KeepRacingTarget } from "./career-view";

/** Links from a finished season or career into the same car and circuit's lap board and an open AI race */
export const KeepRacingLinks: React.FC<{
  target: KeepRacingTarget | null;
  onKeepRacing?: (target: CareerKeepRacing) => void;
  className?: string;
}> = ({ target, onKeepRacing, className }) => {
  const tx = useTranslations("menu.career");
  if (!target || !onKeepRacing) return null;
  const circuit = trackLabel(target.trackId).name;
  const car = carTitle(target.car);
  return (
    <Well className={cx("flex flex-col gap-2.5 px-3.5 py-3", className)}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[14px] font-semibold text-lc-chalk">{tx("keepRacingTitle")}</span>
        <span className="lc-hint">{tx("keepRacingBody", { car, circuit })}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        <Button variant="secondary" size="md" icon={<Icon name="lapTimes" />} onClick={() => onKeepRacing({ kind: "board", ...target })}>
          {tx("keepRacingBoard")}
        </Button>
        <Button variant="secondary" size="md" icon={<Icon name="race" />} onClick={() => onKeepRacing({ kind: "aiRace", ...target })}>
          {tx("keepRacingAiRace")}
        </Button>
      </div>
    </Well>
  );
};

