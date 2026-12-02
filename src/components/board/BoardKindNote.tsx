"use client";

/**
 * One line saying what kind of board this is (#9: Lap times, Time trials and the Hall of Fame read as the same thing
 * in German): any lap on a circuit, the week's set circuit and car on set rules, or the medals of finished weeks.
 */
import React from "react";
import { useTranslations } from "use-intl/react";

export type BoardKind = "lapTimes" | "timeTrials" | "hallOfFame";

export const BoardKindNote: React.FC<{ kind: BoardKind; className?: string }> = ({ kind, className = "" }) => {
  const tx = useTranslations("board.kinds");
  return <p className={`lc-hint m-0 ${className}`}>{tx(kind)}</p>;
};
