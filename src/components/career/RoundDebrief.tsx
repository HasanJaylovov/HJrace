"use client";

import React, { useMemo } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import type { CareerSeries } from "@/lib/career/ladder";
import {
  objectiveProgress,
  type CareerRun,
  type RoundResult,
  type SeasonState,
  type StandingRow,
} from "@/lib/career/career-state";
import { Card, Well, cx } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { PositionBadge } from "@/components/ui/badges";
import { ObjectiveRow, StandingsTable, StatTile, aiLevelLabel, driverDisplay, seriesName, trackLabel } from "./career-ui";
import { ScoreBreakdown } from "./ScoreBreakdown";
import { roundAiOf, roundScoreView, seasonUpTo } from "./career-view";

/**
 * One raced round, as the save keeps it: the result, the championship before and after it, the race score line by
 * line (its multiplier and score the stored ones), the objectives as the round left them. The race-done state of the
 * Next race card (with Advance and Retry in `actions`) and a past round opened from the Schedule or Scoring view
 */
export const RoundDebrief: React.FC<{
  run: CareerRun | undefined;
  series: CareerSeries | undefined;
  roundIndex: number;
  rounds: number;
  result: RoundResult;
  before: readonly StandingRow[];
  after: readonly StandingRow[];
  promotion: number;
  /** The season the round belongs to (`seasonOfRound`): its objectives, scoring version and settings */
  season: SeasonState | null;
  playerName: string;
  playerCode: string;
  /** Advance and Retry on the race-done card */
  actions?: React.ReactNode;
  /** A dialog's title already names the circuit */
  hideTitle?: boolean;
}> = ({ run, series, roundIndex, rounds, result, before, after, promotion, season, playerName, playerCode, actions, hideTitle }) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const track = trackLabel(result.trackId);
  const rivals = run?.rivals ?? [];

  const view = useMemo(
    () =>
      roundScoreView(result, {
        scoring: season?.scoring,
        gridSize: season?.race.gridSize ?? Math.max(result.lines.length, result.grid),
        race: season?.race ?? { raceLength: "medium", aiLevel: "medium", damage: "reduced", gridSize: result.lines.length, qualifying: 0 },
        series: series ?? { skill: 50 },
      }),
    [result, season, series],
  );
  const ai = roundAiOf(result, view);
  const aiDetail = ai ? ("skill" in ai ? tx("aiSkillDetail", { skill: ai.skill }) : aiLevelLabel(ai.level, tx)) : undefined;

  const curr = useMemo(() => (season ? seasonUpTo(season, roundIndex) : null), [season, roundIndex]);
  const prev = useMemo(() => (season && roundIndex > 0 ? seasonUpTo(season, roundIndex - 1) : null), [season, roundIndex]);
  const seasonRaceScore = curr ? curr.rounds.reduce((a, r) => a + (r?.score ?? 0), 0) : null;

  const myIdx = after.findIndex((r) => r.who === "me");
  const myPlace = myIdx >= 0 ? myIdx + 1 : after.length;
  const myRow = myIdx >= 0 ? after[myIdx] : undefined;
  const prevIdx = before.findIndex((r) => r.who === "me");
  const moved = roundIndex > 0 && prevIdx >= 0 ? prevIdx + 1 - myPlace : 0;
  const onPace = myPlace <= promotion;
  let cutNote = onPace ? tx("promotionOnPace") : tx("promotionBehind");
  if (myRow) {
    if (onPace) {
      const firstOut = after[promotion];
      if (firstOut) {
        const margin = myRow.points - firstOut.points;
        cutNote = margin > 0 ? tx("promotionSafeMargin", { points: margin }) : tx("promotionTied", { place: promotion });
      }
    } else {
      const cut = after[promotion - 1];
      if (cut) {
        const deficit = cut.points - myRow.points;
        cutNote = deficit > 0 ? tx("promotionPointsNeeded", { points: deficit, place: promotion }) : tx("promotionTied", { place: promotion });
      }
    }
  }

  const roundPoints = useMemo(() => new Map(result.lines.map((l) => [l.who, l.points])), [result.lines]);
  const sorted = useMemo(() => [...result.lines].sort((a, b) => a.position - b.position), [result.lines]);
  const podium = sorted.slice(0, 3);
  const mine = podium.some((l) => l.who === "me") ? undefined : sorted.find((l) => l.who === "me");

  const podiumCell = (line: (typeof sorted)[number]) => {
    const d = driverDisplay(rivals, line.who, playerName, playerCode);
    return (
      <div
        key={line.who}
        className={cx(
          "flex min-w-0 items-center justify-between gap-2 rounded-lc-nub border px-2.5 py-1.5",
          d.isPlayer ? "border-lc-volt/60 bg-lc-volt text-lc-void" : "border-lc-line bg-lc-carbon/90 text-lc-chalk",
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          {line.dnf ? (
            <Badge tone="bad" variant="solid" size="sm">
              {tx("raceSummaryDnf")}
            </Badge>
          ) : (
            <PositionBadge
              position={line.position}
              player={d.isPlayer}
              size="sm"
              variant={d.isPlayer ? "solid" : undefined}
              className={d.isPlayer ? "bg-lc-void! text-lc-volt!" : undefined}
            />
          )}
          <span className="min-w-0 truncate text-[13px] font-semibold">{d.name}</span>
        </div>
        <span className={cx("lc-mono shrink-0 text-[12px] font-bold", d.isPlayer ? "text-lc-void" : "text-lc-fog")}>
          <bdi>+{line.points}</bdi>
        </span>
      </div>
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-4 short:gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          {!hideTitle ? <h2 className="lc-h2 m-0 text-lc-chalk short:text-[22px]">{track.name}</h2> : null}
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="info" size="sm">
              {tx("roundOf", { round: roundIndex + 1, total: rounds })}
            </Badge>
            {series ? <span className="lc-hint">{seriesName(series, tx)}</span> : null}
            {track.layout ? <span className="lc-hint">{track.layout}</span> : null}
            {result.fastestLap ? (
              <Badge tone="best" size="sm" icon="lapTimes">
                {tx("raceSummaryFastestLap")}
              </Badge>
            ) : null}
            {result.lapsLed > 0 ? (
              <Badge tone="neutral" size="sm">
                {tx("raceSummaryLapsLed", { count: result.lapsLed })}
              </Badge>
            ) : null}
          </div>
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2.5">{actions}</div> : null}
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 short:gap-2">
        <StatTile
          label={tx("raceSummaryFinish")}
          value={result.dnf ? tx("raceSummaryDnf") : `P${result.position}`}
          sub={tx("raceSummaryStarted", { grid: result.grid })}
        />
        <StatTile
          label={tx("raceSummaryChampionship")}
          value={
            <span className="inline-flex items-baseline gap-1.5">
              <span>P{myPlace}</span>
              {moved !== 0 ? (
                <span className={cx("lc-mono text-[12px] font-bold", moved > 0 ? "text-lc-gain" : "text-lc-loss")}>
                  {moved > 0 ? tx("placesGained", { count: moved }) : tx("placesLost", { count: -moved })}
                </span>
              ) : null}
            </span>
          }
          sub={cutNote}
        />
        <StatTile
          label={tx("raceSummaryPoints")}
          value={tx("schedulePoints", { points: result.points })}
          sub={myRow ? tx("raceSummarySeasonPoints", { points: format.number(myRow.points) }) : undefined}
        />
        <StatTile
          label={tx("scoreTotal")}
          value={`+${format.number(result.score)}`}
          sub={seasonRaceScore !== null ? tx("raceSummarySeasonTotal", { score: format.number(seasonRaceScore) }) : undefined}
        />
      </div>

      {podium.length ? (
        <Well className="flex flex-col gap-2 px-3.5 py-2.5">
          <span className="text-[13px] font-semibold text-lc-fog">{tx("raceSummaryPodiumTitle")}</span>
          <div className={cx("grid grid-cols-1 gap-2", mine ? "sm:grid-cols-4" : "sm:grid-cols-3")}>
            {podium.map(podiumCell)}
            {mine ? podiumCell(mine) : null}
          </div>
        </Well>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] short:gap-2.5">
        <Card title={tx("raceScoreTitle")}>
          <ScoreBreakdown breakdown={view.breakdown} partsKnown={view.partsKnown} aiDetail={aiDetail} />
        </Card>

        <div className="flex min-w-0 flex-col gap-4 short:gap-2.5">
          <Card title={tx("standingsAfterTitle")}>
            <StandingsTable
              rows={after}
              before={roundIndex > 0 ? before : undefined}
              roundPoints={roundPoints}
              promotion={promotion}
              rivals={rivals}
              playerName={playerName}
              playerCode={playerCode}
              compact
              showWins={false}
            />
          </Card>
          {curr && curr.objectives.length ? (
            <Card title={tx("objectivesTitle")} bodyClassName="flex flex-col gap-2">
              {curr.objectives.map((o) => {
                const now = objectiveProgress(o, curr);
                const was = prev ? objectiveProgress(o, prev) : null;
                const delta = was && !was.done && now.done ? "done" : was && !was.failed && now.failed ? "failed" : null;
                return <ObjectiveRow key={o.kind} objective={o} season={curr} delta={delta} />;
              })}
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
};
