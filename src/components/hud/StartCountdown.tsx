"use client";

import React, { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry } from "@/types/f1";
import {
  BIG_JUMP_START_PENALTY_S,
  JUMP_START_PENALTY_S,
  ROLLING_BIG_SPEED_PENALTY_S,
  ROLLING_SPEED_PENALTY_S,
} from "@/lib/sim/race-start";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons/Icon";
import { HUD_GLASS } from "./hud-format";
import { SkinBanner, SkinTag, useHudSkin } from "./styles/third-party-skin";

type StartNotice = NonNullable<CarTelemetry["startNotice"]>;

/** "4:32" */
const clock = (s: number) => {
  const whole = Math.max(0, Math.ceil(s));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

/**
 * The one-line launch tip for the start coming: hold the clutch and the revs on a manual start, the formation speed on
 * a rolling one, each with its time penalty when the room gives them. Nothing for an assisted start (the car is held)
 */
export function useLaunchTip(launch: StartNotice["launch"] | undefined, penalties: boolean): string | null {
  const tx = useTranslations("hud.startCountdown");
  return useMemo(() => {
    if (launch === "manual") {
      return penalties ? tx("manualTipPenalty", { small: JUMP_START_PENALTY_S, big: BIG_JUMP_START_PENALTY_S }) : tx("manualTip");
    }
    if (launch === "rolling") {
      return penalties
        ? tx("rollingTipPenalty", { small: ROLLING_SPEED_PENALTY_S, big: ROLLING_BIG_SPEED_PENALTY_S })
        : tx("rollingTip");
    }
    return null;
  }, [tx, launch, penalties]);
}

/**
 * The clock to a multiplayer race's start lights (issue #222), one small pill at the top as qualifying's clock is,
 * while the player drives around before a scheduled race. The HUD toggle clears it with the other panels
 */
export const StartClock: React.FC<{ notice: StartNotice }> = ({ notice }) => {
  const skin = useHudSkin();
  const tx = useTranslations("hud.startCountdown");
  // The clock re-renders every frame: its words are read once per language
  const words = useMemo(() => ({ label: tx("clock"), badge: tx("badge") }), [tx]);
  const time = clock(notice.leftS);
  if (skin !== null) {
    return (
      <SkinBanner role="timer" aria-label={words.label} cut="sm" className="relative inline-flex h-8 items-center gap-2 pe-3.5 ps-1.5">
        <SkinTag className="px-2 py-0.5 text-[11px] font-bold uppercase">{words.badge}</SkinTag>
        <span className="lc-data text-[15px] leading-none">{time}</span>
      </SkinBanner>
    );
  }
  return (
    <div role="timer" aria-label={words.label} className={`relative inline-flex h-8 items-center gap-2 rounded-full pe-3.5 ps-1.5 text-lc-chalk ${HUD_GLASS}`}>
      <Badge tone="neutral" variant="solid" size="sm" icon="time">
        {words.badge}
      </Badge>
      <span className="lc-data text-[15px] leading-none">{time}</span>
    </div>
  );
};

/**
 * The reminder 30 s before a multiplayer race's start lights (issue #222), at the top centre with race control's notices:
 * the seconds left and, when the start can cost a penalty, how to launch. It stays up with the HUD cleared, as the
 * other calls do
 */
export const StartReminder: React.FC<{ notice: StartNotice }> = ({ notice }) => {
  const skin = useHudSkin();
  const tx = useTranslations("hud.startCountdown");
  const tip = useLaunchTip(notice.launch, notice.penalties);
  const seconds = Math.max(1, Math.ceil(notice.leftS));
  // The seconds and their unit keep their case: the title's capitals would make "28 s" read "28 S". The words take
  // their own direction in the left-to-right HUD, so Arabic keeps the number and its unit together
  const title = useMemo(
    () => tx.rich("reminder", { seconds, n: (chunks) => <span className="normal-case tabular-nums">{chunks}</span> }),
    [tx, seconds]
  );
  if (skin !== null) {
    return (
      <SkinBanner role="status" tone="caution" cut="sm" className="relative mt-1 inline-flex min-h-10 max-w-[560px] items-center gap-2.5 py-1.5 pe-4 ps-2.5">
        <SkinTag tone="caution" filled className="inline-flex items-center px-1.5 py-1">
          <Icon name="time" size="xs" />
        </SkinTag>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span dir="auto" className="text-[15px] font-bold whitespace-nowrap uppercase">{title}</span>
          {tip ? <span dir="auto" className="text-[13px] leading-snug font-semibold">{tip}</span> : null}
        </span>
      </SkinBanner>
    );
  }
  return (
    <div
      role="status"
      className={`relative mt-1 inline-flex min-h-10 max-w-[560px] items-center gap-2.5 rounded-lc-row py-1.5 pe-4 ps-2.5 text-lc-chalk inset-ring inset-ring-lc-caution/60 ${HUD_GLASS}`}
    >
      <Badge tone="warn" variant="soft" size="lg" icon="time" />
      <span className="flex min-w-0 flex-col gap-1">
        <span dir="auto" className="lc-disp text-[17px] leading-none whitespace-nowrap">{title}</span>
        {tip ? <span dir="auto" className="text-[13px] leading-snug font-medium text-lc-fog">{tip}</span> : null}
      </span>
    </div>
  );
};

/**
 * In place of the assisted start's "hold the throttle" through the grid's countdown before the lights: a manual start's
 * tip, since the throttle held with the clutch out takes the car away at the first light, a jump start
 */
export const GridLaunchTip: React.FC<{ notice: StartNotice }> = ({ notice }) => {
  const skin = useHudSkin();
  const tip = useLaunchTip(notice.launch, notice.penalties);
  if (!tip) return null;
  if (skin !== null) {
    return (
      <SkinBanner cut="sm" className="inline-flex min-h-10 items-center gap-2.5 py-1.5 pe-4 ps-3">
        <Icon name="play" size="xs" />
        <span dir="auto" className="text-[13px] font-semibold sm:text-[14px]">{tip}</span>
      </SkinBanner>
    );
  }
  return (
    <div className={`inline-flex min-h-10 items-center gap-2.5 rounded-lc-row py-1.5 pe-4 ps-3 ${HUD_GLASS}`}>
      <Icon name="play" size="xs" className="text-lc-volt" />
      <span dir="auto" className="lc-title text-[13px] text-lc-chalk sm:text-[14px]">{tip}</span>
    </div>
  );
};
