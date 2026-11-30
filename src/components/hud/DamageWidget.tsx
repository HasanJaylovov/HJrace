"use client";

import React, { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import type { PlayerDamageStatus } from "@/types/f1";
import { Icon } from "@/components/ui/icons/Icon";
import { t as tr } from "@/i18n/runtime";
import { HUD_CAUTION, HUD_GLASS, HUD_LBL, HUD_LOSS, perLanguage } from "./hud-format";
import { skinCss, SkinPanel, useHudSkin } from "./styles/third-party-skin";
import { TopDownCar } from "./styles/game-style-parts";
import type { CarClassCode } from "@/components/ui/badges/class-colors";

/** Untouched line grey → fog for a scratch → caution → loss, with the damage (the % and the worst part are written beside it) */
export function damageColor(d: number): string {
  if (d < 0.05) return "var(--color-lc-line)";
  if (d < 0.35) return "var(--color-lc-fog)";
  if (d < 0.7) return HUD_CAUTION;
  return HUD_LOSS;
}

const pct = (d: number) => `${Math.round(d * 100)}%`;

const partWords = perLanguage(() => ({
  frontWing: tr("hud.damageWidget.part.frontWing"),
  rearWing: tr("hud.damageWidget.part.rearWing"),
  floor: tr("hud.damageWidget.part.floor"),
  frontAero: tr("hud.damageWidget.part.frontAero"),
  rearAero: tr("hud.damageWidget.part.rearAero"),
  bodywork: tr("hud.damageWidget.part.bodywork"),
  suspension: tr("hud.damageWidget.part.suspension"),
}));

/**
 * The part that is worst off, in a word or two, named for the car's body: an open-wheeler's wings and floor, a closed
 * car's (GT, prototype, classic, road) front and rear aero and bodywork
 */
export function worstPart(d: PlayerDamageStatus, carClass: CarClassCode = "openWheel"): string {
  const susp = Math.max(...d.suspension);
  const w = partWords();
  const open = carClass === "openWheel";
  const parts: [string, number][] = [
    [open ? w.frontWing : w.frontAero, d.front],
    [open ? w.rearWing : w.rearAero, d.rear],
    [open ? w.floor : w.bodywork, Math.max(d.left, d.right)],
    [w.suspension, susp],
  ];
  parts.sort((a, b) => b[1] - a[1]);
  return parts[0][0];
}

/**
 * The player's car from above, drawn for its class (an open-wheeler or a closed car, as the layouts' own drawings):
 * each body zone and corner coloured by its damage, a puncture marked on its tyre. Shown once something is broken.
 */
export const DamageWidget: React.FC<{ damage: PlayerDamageStatus | undefined; carClass?: CarClassCode }> = ({ damage, carClass = "openWheel" }) => {
  const skin = useHudSkin();
  const tx = useTranslations("hud.damageWidget");
  const L = useMemo(() => ({ damage: tx("label"), out: tx("out"), puncture: tx("puncture") }), [tx]);
  if (!damage) return null;
  const title = tx(damage.punctured.some(Boolean) ? "titlePunctured" : "title", {
    front: pct(damage.front),
    rear: pct(damage.rear),
    left: pct(damage.left),
    right: pct(damage.right),
  });
  const body = (
    <>
      {/* The same 34 × 60 box as before: the drawing's own 100 × 144 space, cropped to the car */}
      <svg viewBox="12 4 76 134" width="34" height="60" aria-hidden="true">
        <TopDownCar openWheel={carClass === "openWheel"} damage={damage} />
      </svg>
      <div className="flex flex-col gap-0.5">
        <span className={skin ? `text-[9px] font-bold tracking-[0.08em] uppercase ${skinCss.inkDim}` : HUD_LBL}>{L.damage}</span>
        <span className="lc-data text-[18px] leading-none" style={{ color: damage.terminal ? HUD_LOSS : damageColor(Math.max(0.05, damage.overall)) }}>
          {damage.terminal ? L.out : pct(damage.overall)}
        </span>
        {damage.punctured.some(Boolean) ? (
          <span className={`inline-flex items-center gap-1 ${skin ? `text-[9px] font-bold uppercase ${skinCss.inkLoss}` : `${HUD_LBL} text-lc-loss`}`}>
            <Icon name="puncture" size="xs" className="size-3" />
            {L.puncture}
          </span>
        ) : (
          <span className={skin ? `text-[9px] font-bold tracking-[0.06em] uppercase ${skinCss.inkSoft}` : HUD_LBL}>{worstPart(damage, carClass)}</span>
        )}
      </div>
    </>
  );
  if (skin) {
    const tone = damage.terminal || damage.overall >= 0.7 ? "loss" : damage.overall >= 0.35 ? "caution" : "default";
    return (
      <SkinPanel cut="sm" tone={tone} className="pointer-events-none" innerClassName="flex items-center gap-2.5 px-3 py-2" title={title}>
        {body}
      </SkinPanel>
    );
  }
  return (
    <div className={`pointer-events-none flex items-center gap-2.5 rounded-lc-tile px-3 py-2 ${HUD_GLASS}`} title={title}>
      {body}
    </div>
  );
};
