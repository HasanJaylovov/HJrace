"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { CareerSave } from "@/lib/career/career-state";
import { CareerScreen } from "@/components/career/CareerScreen";
import type { CareerKeepRacing, CareerSummary } from "@/components/career/career-screen-types";
import { FULL, KIT_STATES, PLAYER_CODE, PLAYER_NAME } from "./fixtures";

/**
 * The career screen in every state it has (fixtures.ts), one per `?state=` id; without one, the list of states.
 * `?cars=full` opens a state with every upcoming car present. Retry here only sets the round aside (the game waits on
 * the career's rules for it); keep racing names its target instead of leaving the screen.
 */
export const CareerKitClient: React.FC = () => {
  const params = useSearchParams();
  const id = params.get("state");
  const build = id ? KIT_STATES[id] : undefined;
  const initial = useMemo(() => build?.(), [build]);
  const content = params.get("cars") === "full" ? FULL : initial?.content;

  const [save, setSave] = useState<CareerSave | null>(initial?.save ?? null);
  const [summaries, setSummaries] = useState<CareerSummary[]>(initial?.summaries ?? []);
  const [unfinished, setUnfinished] = useState(initial?.unfinished ?? null);
  const [kept, setKept] = useState<CareerKeepRacing | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  if (!id || !initial || !save || !content) {
    return (
      <main className="min-h-dvh bg-lc-void px-4 py-8 text-lc-chalk sm:px-10">
        <h1 className="lc-h1 m-0">Career kit</h1>
        <p className="lc-hint mt-2 mb-6">{id ? `No state "${id}".` : "Every state of the career screen."} Add ?cars=full for every upcoming car.</p>
        <ul className="m-0 grid list-none grid-cols-1 gap-1.5 p-0 sm:grid-cols-2 xl:grid-cols-3">
          {Object.keys(KIT_STATES).map((k) => (
            <li key={k}>
              <a className="lc-mono text-[14px] text-lc-chalk underline-offset-4 hover:underline" href={`?state=${k}`}>
                {k}
              </a>
            </li>
          ))}
        </ul>
      </main>
    );
  }

  return (
    <div className="h-dvh w-dvw bg-lc-void text-lc-chalk" data-kit-state={id}>
      {mounted ? (
        <CareerScreen
          save={save}
          content={content}
          playerCode={PLAYER_CODE}
          playerName={PLAYER_NAME}
          onSave={setSave}
          onClose={() => {}}
          onRaceNext={() => {}}
          onTestDay={() => {}}
          summaries={summaries}
          onCloseSummary={() => setSummaries((s) => s.slice(1))}
          unfinished={unfinished}
          onResolveUnfinished={() => setUnfinished(null)}
          onRetryRound={(runId) => {
            // Kit only: the round set aside and a mulligan counted (the game needs the career's rules to do this)
            const top = summaries[0];
            setSave((cur) => {
              if (!cur || top?.kind !== "race") return cur;
              return {
                ...cur,
                runs: cur.runs.map((r) =>
                  r.id !== runId || !r.season
                    ? r
                    : {
                        ...r,
                        season: {
                          ...r.season,
                          rounds: r.season.rounds.map((x, i) => (i === top.roundIndex ? null : x)),
                          mulligansUsed: r.season.mulligansUsed + 1,
                          roundRetries: (r.season.roundRetries ?? 0) + 1,
                        },
                      },
                ),
              };
            });
            setSummaries((s) => s.slice(1));
          }}
          onKeepRacing={setKept}
          initialView={initial.view}
        />
      ) : null}
      {kept ? (
        <div role="status" className="fixed inset-x-4 bottom-4 z-[2147483000] rounded-lc-row border border-lc-line bg-lc-carbon px-4 py-2 text-[13px]">
          Keep racing: {kept.kind} · {kept.trackId} · {kept.car}
        </div>
      ) : null}
    </div>
  );
};
