/**
 * The words for the player's car damage, named for its body (an open-wheeler's wings and floor, a closed car's aero and
 * bodywork): the damage widget's worst part. Plain functions, so the checks in scripts/verify can read them.
 */
import type { PlayerDamageStatus } from "@/types/f1";
import type { CarClassCode } from "@/components/ui/badges/class-colors";
import { t as tr } from "@/i18n/runtime";
import { perLanguage } from "@/lib/per-language";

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
