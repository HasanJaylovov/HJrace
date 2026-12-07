"use client";

import { getActivePointToPoint } from "@/lib/track-data";
import React, { useMemo, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry, TireCompound } from "@/types/f1";
import { Badge } from "@/components/ui/Badge";
import { CompoundGlyph } from "@/components/ui/badges/CompoundBadge";
import { FlagIcon, type FlagKind } from "@/components/ui/badges/FlagIcon";
import { Icon } from "@/components/ui/icons/Icon";
import { DeltaBadge } from "@/components/ui/badges/DeltaBadge";
import { useUnits } from "@/lib/settings/ui-prefs";
import {
  atShiftPoint,
  deltaDigits,
  formatDeltaFit,
  formatLapClock,
  formatLapTime,
  formatSpeed,
  formatTemp,
  HUD_BEST,
  HUD_CAUTION,
  HUD_GAIN,
  HUD_GREEN,
  HUD_LOSS,
  HUD_RED,
  HUD_SHIFT,
  speedUnit,
  tyreHeatColor,
} from "../hud-format";
import { aeroReadout } from "../aero-label";
import { anchor, formatOnce, gearLabel, HUD_LBL, hudPartDrawn, InvalidTag, MiniMap, type HudDesignProps } from "./hud-style-parts";
import { useDisplayLap } from "./third-party-parts";

/** A phone in either orientation: narrow, or a landscape screen this short */
const PHONE_QUERY = "(max-width: 639px), (max-height: 479px)";

function subscribePhone(onChange: () => void) {
  const mq = window.matchMedia(PHONE_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

/** True on a phone-sized screen, where the Phone HUD replaces the chosen style */
export function usePhoneLayout(): boolean {
  return useSyncExternalStore(
    subscribePhone,
    () => window.matchMedia(PHONE_QUERY).matches,
    () => false,
  );
}

/** The Phone HUD's words in the current language, resolved once per language */
function usePhoneWords() {
  const tx = useTranslations("hudStyles.phone");
  const tb = useTranslations("hudStyles.blade");
  return useMemo(
    () => ({
      timing: tx("timing"),
      outLap: tx("outLap"),
      best: tx("best"),
      /** "Lap 3" on a circuit, "Run 3" on a hill climb */
      lapOrRun: formatOnce((kind: "lap" | "run", lap: number) => tx("lapOrRun", { kind, lap: String(lap) })),
      raceLap: formatOnce((lap: number, total: number) =>
        total ? tx("raceLapOfTotal", { lap: String(lap), total: String(total) }) : tx("raceLap", { lap: String(lap) }),
      ),
      /** The race's length, on the grid */
      raceLaps: formatOnce((laps: number) => tx("raceLaps", { laps: String(laps) })),
      tyres: tx("tyres"),
      limits: tb("limits"),
      limitsSpoken: formatOnce((count: number, of: number) => tb("limitsSpoken", { count, of })),
      penalty: formatOnce((seconds: number) => tb("penalty", { seconds })),
      flags: {
        vsc: tb("flags.vsc"),
        vscEnding: tb("flags.vscEnding"),
        yellow: tb("flags.yellow"),
        doubleYellow: tb("flags.doubleYellow"),
        blue: tb("flags.blue"),
      },
    }),
    [tx, tb],
  );
}

/** Rev lights in the speed pod */
const LEDS = 12;
const ledColor = (i: number) => (i < 5 ? HUD_GREEN : i < 9 ? HUD_RED : HUD_SHIFT);

/**
 * The HUD glass without its backdrop blur: on a phone each blurred panel re-blurs the moving 3D view every frame,
 * and at 74 % void the blur barely shows
 */
const PHONE_GLASS = "border border-white/7 bg-lc-void/74 shadow-lc-pop";

/** The corners as the telemetry lists them: front left, front right, rear left, rear right */
const CORNERS = [0, 1, 2, 3] as const;

/**
 * The tyres, when the player shows them (#288): each one's temperature, its bar filled to the tread left in the colour
 * of its heat (the punctured one red, with the puncture mark), then the compound and the most worn tyre's tread
 */
const PhoneTyres: React.FC<{ t: CarTelemetry; compound: TireCompound; label: string }> = ({ t, compound, label }) => {
  const units = useUnits();
  const tx = useTranslations("hudStyles.phone");
  // The same corner names and puncture word as Blade's tyre cell
  const tb = useTranslations("hudStyles.blade");
  const window = t.tireOptimalTempC ?? ([85, 105] as const);
  const punctured = (t.race?.damage ?? t.practiceDamage)?.punctured;
  const treads = CORNERS.map((i) => Math.max(0, Math.min(100, Math.round(100 - (t.tireWearPct[i] ?? 0)))));
  const least = Math.min(...treads);
  const corners = [tb("corners.fl"), tb("corners.fr"), tb("corners.rl"), tb("corners.rr")];
  return (
    <section role="group" aria-label={label} className={`flex flex-col gap-1.5 rounded-lc-row px-2 pt-2 pb-1.5 phone:gap-1 phone:px-1.5 phone:pt-1.5 phone:pb-1 ${PHONE_GLASS}`}>
      <div className="grid grid-cols-2 gap-x-2.5 gap-y-1.5 phone:gap-x-2 phone:gap-y-1">
        {CORNERS.map((i) => {
          // The damage lists its corners FR, FL, RR, RL; the temperatures go FL, FR, RL, RR
          const flat = Boolean(punctured?.[i ^ 1]);
          const temp = t.tireTempsC[i] ?? 0;
          const heat = flat ? HUD_LOSS : tyreHeatColor(temp, window);
          const text = formatTemp(temp, units);
          return (
            <span
              key={i}
              aria-label={flat ? `${corners[i]}: ${tb("punctured")}` : tx("tyre", { corner: corners[i], temp: text, tread: treads[i] })}
              className="flex items-center gap-1.5"
            >
              <i aria-hidden className="relative block h-[22px] w-[9px] overflow-hidden rounded-[3px] border-[1.5px] phone:h-[19px] phone:w-[8px]" style={{ borderColor: heat }}>
                <i className="absolute inset-x-0 bottom-0 block" style={{ height: `${treads[i]}%`, backgroundColor: heat }} />
              </i>
              {flat ? (
                <Icon name="puncture" size="xs" className="size-4 text-lc-loss" />
              ) : (
                <span className="lc-data w-[34px] text-[14px] leading-none text-lc-chalk phone:w-[30px] phone:text-[12px]">{text}</span>
              )}
            </span>
          );
        })}
      </div>
      <div className="flex items-center justify-between border-t border-white/8 pt-1">
        <CompoundGlyph compound={compound} size={14} />
        <span className="lc-data text-[11px] leading-none" style={{ color: least < 25 ? HUD_LOSS : least < 50 ? HUD_CAUTION : "var(--color-lc-fog)" }}>
          {least}%
        </span>
      </div>
    </section>
  );
};

/**
 * Phone: one HUD for small screens, after the mobile racers. Everything lives
 * along the top edge so the thumbs on the steering pad and pedals never cover it: speed and gear
 * top-centre, position, lap and delta top-right, a small map on the same glass top-left under the touch pause / camera buttons.
 * The delta and best lap wait until there is a lap to compare with.
 * In portrait the speed pod drops under the top row and the map steps aside. It sits in the HUD's
 * safe frame, so its offsets start where a notch or the Dynamic Island ends. The tyres are there for a player who
 * shows them in the layout editor: under the map on the left (under the speed pod on a phone stood up).
 */
export const PhoneHud: React.FC<HudDesignProps> = ({ t, deltaS, map, revRange, scale, touch, lapInvalid, compound = "medium" }) => {
  const race = t.race;
  const [revStart, revFull] = revRange;
  const lit = Math.round(Math.min(1, Math.max(0, (t.rpm - revStart) / (revFull - revStart))) * LEDS);
  const shift = atShiftPoint(t.rpm, revFull);
  const hasErs = t.f12026?.hasErs ?? true;
  const units = useUnits();
  const aero = aeroReadout(t);
  const w = usePhoneWords();

  const lap = useDisplayLap(t);
  const limits = t.trackLimits;
  const playerRow = race?.standings.find((s) => s.isPlayer);
  const totalPenaltyS = Math.max(limits?.penaltyS ?? 0, playerRow?.penaltyS ?? 0);
  const showLimits = Boolean(limits && (race || limits.warnings > 0 || limits.penaltyS > 0));
  const limitCount = limits ? limits.warnings : 0;
  const limitOf = limits ? Math.max(1, limits.strikesPerPenalty) : 0;
  const damage = race?.damage ?? t.practiceDamage;
  const hasPuncture = Boolean(damage?.punctured.some(Boolean));
  const showDamage = Boolean(damage && (damage.terminal || hasPuncture || damage.overall >= 0.08));
  const activeFlag: { flag: FlagKind; text: string; note?: string; tone: string } | null =
    race && race.phase === "racing"
      ? race.vsc
        ? {
            flag: "doubleYellow",
            text: race.vsc.phase === "ending" ? w.flags.vscEnding : w.flags.vsc,
            note: formatDeltaFit(race.vsc.deltaS, 1),
            tone: race.vsc.deltaS < -0.5 ? "bg-lc-loss text-lc-chalk" : "bg-lc-caution text-lc-void",
          }
        : race.doubleYellow
          ? { flag: "doubleYellow", text: w.flags.doubleYellow, tone: "bg-lc-caution text-lc-void" }
          : race.yellow
            ? { flag: "yellow", text: w.flags.yellow, tone: "bg-lc-caution text-lc-void" }
            : race.blueFlag
              ? { flag: "blue", text: w.flags.blue, note: race.blueFlag, tone: "bg-lc-cyan text-lc-void" }
              : null
      : null;
  const showFooter = showLimits || totalPenaltyS > 0 || showDamage;

  return (
    <div className="pointer-events-none absolute inset-0 select-none">
      {/* Top-left: map, under the touch pause / camera buttons when they are up, on the same glass as the other
          panels so it never floats over the scenery */}
      <div
        className={`absolute hidden rounded-lc-tile p-1.5 landscape:block phone:rounded-lc-row phone:p-1 ${PHONE_GLASS}`}
        style={{ top: touch ? 64 : 12, left: touch ? 16 : 12, ...anchor(scale, "top left") }}
      >
        <MiniMap map={map} t={t} sectors className="block h-[92px] w-[92px] phone:h-[76px] phone:w-[76px]" stroke={34} />
      </div>

      {/* Tyres (hidden until the player shows them): under the map in landscape, beside the speed pod on a portrait
          tablet, under it on a portrait phone */}
      {hudPartDrawn("center left") ? (
        <div
          className={`absolute portrait:top-[124px] phone:portrait:top-[224px] ${touch ? "landscape:top-[182px] phone:landscape:top-[162px]" : "landscape:top-[130px] phone:landscape:top-[110px]"}`}
          style={{ left: touch ? 16 : 12, ...anchor(scale, "center left") }}
        >
          <PhoneTyres t={t} compound={compound} label={w.tyres} />
        </div>
      ) : null}

      {/* Speed pod: top-centre in landscape, under the top row in portrait (on a phone, under the timing pod at its
          tallest, with a flag and the limits / damage line) */}
      <div
        className="absolute left-1/2 -translate-x-1/2 portrait:top-[124px] phone:portrait:top-[148px] landscape:top-3"
        style={anchor(scale, "top center")}
      >
        <div className={`flex items-center gap-2.5 rounded-lc-card p-1.5 pr-3.5 phone:gap-2 phone:rounded-lc-tile phone:p-1 phone:pr-3 ${PHONE_GLASS}`}>
          <span
            className={`flex h-[60px] w-[56px] shrink-0 items-center justify-center rounded-lc-row transition-colors duration-75 phone:h-[46px] phone:w-[44px] phone:rounded-lc-row ${
              shift ? "bg-lc-cyan text-lc-void" : "bg-lc-volt text-lc-void"
            }`}
          >
            <span className="lc-disp text-[40px] leading-none phone:text-[30px]">{gearLabel(t.gear)}</span>
          </span>
          <div className="flex w-[112px] flex-col gap-1.5 phone:w-[96px] phone:gap-1">
            <div className="flex gap-0.75" aria-hidden>
              {Array.from({ length: LEDS }, (_, i) => (
                <span
                  key={i}
                  className="h-1 flex-1 rounded-full"
                  style={{ backgroundColor: shift ? HUD_SHIFT : i < lit ? ledColor(i) : "var(--color-lc-titanium)" }}
                />
              ))}
            </div>
            <div className="flex items-baseline justify-between">
              <span className="lc-data text-[30px] leading-none tracking-[-0.02em] text-lc-chalk phone:text-[23px]">{formatSpeed(t.speedKmh, units)}</span>
              <span className={HUD_LBL}>{speedUnit(units)}</span>
            </div>
            {hasErs ? (
              <div className="flex items-center gap-1.5">
                <Icon name="ers" size="xs" className={`size-3 ${t.mgukPowerKw > 0 ? "text-lc-info" : "text-lc-slate"}`} />
                <span className="relative h-1 flex-1 overflow-hidden rounded-full bg-white/10">
                  <span className="absolute inset-y-0 left-0 rounded-full bg-lc-info" style={{ width: `${t.ersBatteryPercent}%` }} />
                </span>
                {aero.open ? <Badge tone="info" variant="solid" size="hud" icon="drsOpen" aria-label={aero.label} /> : null}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Top-right: position (race) or lap, the running lap and the delta. The lap toast tucks under it on a phone held
          sideways (LapSummary's chip) */}
      <div
        data-phone-timing=""
        className="absolute w-[176px] landscape:w-[196px] phone:w-[160px]"
        style={{ top: 12, right: 12, ...anchor(scale, "top right") }}
      >
        <section aria-label={w.timing} className={`flex flex-col gap-1.5 rounded-lc-tile px-3 pt-2 pb-2.5 phone:gap-1 phone:rounded-lc-row phone:px-2.5 phone:pt-1.5 phone:pb-2 ${PHONE_GLASS}`}>
          <div className="flex items-baseline justify-between gap-2">
            {race ? (
              <span className="lc-disp text-[26px] leading-none text-lc-chalk phone:text-[21px]">
                P{race.position}
                <span className="text-[16px] text-lc-slate phone:text-[13px]">/{race.standings.length}</span>
              </span>
            ) : (
              <span className="lc-disp text-[22px] leading-none text-lc-chalk phone:text-[18px]">
                {t.outLap ? w.outLap : w.lapOrRun(getActivePointToPoint() ? "run" : "lap", lap)}
              </span>
            )}
            {race ? (
              // On the grid the race's length, as Blade gives it, read in its language's direction ("5 لفات"); then the
              // lap of the race, left to right so 4/5 never turns into 5/4
              race.phase === "lights" && race.totalLaps ? (
                <span className={HUD_LBL} dir="auto">
                  {w.raceLaps(race.totalLaps)}
                </span>
              ) : (
                <span className={HUD_LBL}>{w.raceLap(lap, race.totalLaps ?? 0)}</span>
              )
            ) : null}
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className={`lc-data text-[17px] leading-none phone:text-[15px] ${lapInvalid ? "text-lc-loss" : "text-lc-chalk"}`}>
              {formatLapClock(t)}
            </span>
            {deltaS === null ? null : (
              // As wide as an ordinary delta however far off the lap is ("+41.84", "+123.4"): fewer decimals, never a held 9.999
              <DeltaBadge
                seconds={Math.max(-999.9, Math.min(999.9, deltaS))}
                digits={deltaDigits(deltaS)}
                size="sm"
                variant="solid"
                className="w-17 justify-center phone:w-15"
              />
            )}
          </div>
          {/* The best lap once there is one; an invalid lap says so either way */}
          {t.bestLapTimeMs || lapInvalid ? (
            <span className="flex items-center justify-between">
              {lapInvalid ? <InvalidTag /> : <span className={HUD_LBL}>{w.best}</span>}
              {t.bestLapTimeMs ? (
                <span className="lc-data text-[11px]" style={{ color: race ? HUD_GAIN : HUD_BEST }}>
                  {formatLapTime(t.bestLapTimeMs)}
                </span>
              ) : null}
            </span>
          ) : null}
          {/* Persistent non-green flag / VSC status tucked cleanly inside the top-right timing pod */}
          {activeFlag ? (
            <div
              role="status"
              className={`lc-mono flex items-center justify-between gap-1.5 rounded-lc-nub px-1.5 py-0.5 text-[10px] leading-none font-extrabold tracking-[0.08em] uppercase ${activeFlag.tone}`}
            >
              <span className="flex items-center gap-1 truncate">
                <FlagIcon flag={activeFlag.flag} size={12} />
                <span className="truncate">{activeFlag.text}</span>
              </span>
              {activeFlag.note ? <span className="lc-data shrink-0 tracking-normal">{activeFlag.note}</span> : null}
            </div>
          ) : null}
          {/* Persistent track-limits counter, time penalties, and car damage summary */}
          {showFooter ? (
            <div className="flex items-center justify-between gap-1.5 border-t border-white/10 pt-1">
              {showLimits ? (
                <span className="inline-flex items-center gap-1" aria-label={w.limitsSpoken(limitCount, limitOf)}>
                  <span className={HUD_LBL}>{w.limits}</span>
                  <span className={`lc-data text-[11px] leading-none font-bold ${limitCount > 0 ? "text-lc-caution" : "text-lc-chalk"}`}>
                    {limitCount}/{limitOf}
                  </span>
                  {limitOf <= 6 ? (
                    <span aria-hidden className="flex gap-0.5">
                      {Array.from({ length: limitOf }, (_, i) => (
                        <i key={i} className={`block size-1.5 rounded-[1px] ${i < limitCount ? "bg-lc-caution" : "bg-white/15"}`} />
                      ))}
                    </span>
                  ) : null}
                </span>
              ) : <span />}
              <span className="inline-flex shrink-0 items-center gap-1.5">
                {totalPenaltyS > 0 ? (
                  <span className="lc-mono text-[11px] leading-none font-bold text-lc-loss">{w.penalty(totalPenaltyS)}</span>
                ) : null}
                {showDamage && damage ? (
                  <span
                    className={`lc-data inline-flex items-center gap-0.5 text-[10px] leading-none font-bold ${
                      damage.terminal || hasPuncture || damage.overall >= 0.45 ? "text-lc-loss" : "text-lc-caution"
                    }`}
                  >
                    <Icon name={hasPuncture ? "puncture" : "damage"} size="xs" className="size-3" />
                    {Math.round(damage.overall * 100)}%
                  </span>
                ) : null}
              </span>
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
};
