"use client";

/**
 * A private room's host as race director, during a race: calls one driver by hand (race-session.ts `directorCall`).
 * A warning, a time penalty added at the flag, back to the pits, or a disqualification. The calls reach every player
 * as race control's own do, and their penalties go into the official result.
 */
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, ConfirmDialog, Modal, Stepper } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { formatLapTime } from "./hud-format";
import type { StewardCall } from "@/lib/net/wire";
import { DIRECTOR_MAX_PENALTY_S, type DirectorAction } from "@/lib/sim/race-session";

export interface RaceDirectorProps {
  /** Calls a driver; false when the call can't be made (the result is final, the car not in the race) */
  call: (peerId: string, action: DirectorAction) => boolean;
  /** The race director's calls this race, first first */
  calls: readonly StewardCall[];
}

/** The penalty the custom stepper starts at (s) */
const CUSTOM_DEFAULT_S = 15;

/** A call in the log: what it was, in the host's words */
function useCallLabel() {
  const tx = useTranslations("hud.multiplayerPanel.raceDirector");
  return (c: StewardCall) => {
    switch (c.kind) {
      case "time_penalty":
        return tx("logPenalty", { seconds: c.seconds ?? 0 });
      case "dq":
        return tx("logDq");
      case "pits":
        return tx("logPits");
      default:
        return tx("logWarning");
    }
  };
}

export function RaceDirectorDialog({
  driver,
  onClose,
  director,
}: {
  /** The driver being called; null: closed */
  driver: { peerId: string; code: string; name: string } | null;
  onClose: () => void;
  director: RaceDirectorProps;
}) {
  const tx = useTranslations("hud.multiplayerPanel.raceDirector");
  const label = useCallLabel();
  const [custom, setCustom] = useState(CUSTOM_DEFAULT_S);
  const [confirmDq, setConfirmDq] = useState(false);
  const [refused, setRefused] = useState(false);
  const open = driver !== null;

  useEffect(() => {
    if (!open) return;
    setRefused(false);
    setConfirmDq(false);
  }, [open, driver?.peerId]);

  const act = (action: DirectorAction) => {
    if (!driver) return;
    setRefused(!director.call(driver.peerId, action));
  };
  const theirs = driver ? director.calls.filter((c) => c.peer === driver.peerId) : [];
  const dq = theirs.some((c) => c.kind === "dq");
  const totalS = theirs.reduce((s, c) => s + (c.kind === "time_penalty" ? (c.seconds ?? 0) : 0), 0);

  return (
    <>
      <Modal
        open={open && !confirmDq}
        onClose={onClose}
        size="md"
        title={driver ? tx("title", { name: driver.name }) : ""}
        subtitle={driver ? <span className="lc-mono text-lc-slate">{driver.code}</span> : undefined}
        footer={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              {tx("done")}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-5">
          <p className="lc-body m-0">{tx("body")}</p>
          <div className="flex flex-col gap-2.5">
            <span className="lc-field-label">{tx("timePenalty")}</span>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" disabled={dq} onClick={() => act({ kind: "time_penalty", seconds: 5 })}>
                {tx("plusSeconds", { seconds: 5 })}
              </Button>
              <Button variant="secondary" disabled={dq} onClick={() => act({ kind: "time_penalty", seconds: 10 })}>
                {tx("plusSeconds", { seconds: 10 })}
              </Button>
              <Stepper
                aria-label={tx("customSeconds")}
                value={custom}
                onChange={setCustom}
                min={1}
                max={DIRECTOR_MAX_PENALTY_S}
                format={(v) => tx("seconds", { seconds: v })}
              />
              <Button variant="secondary" disabled={dq} onClick={() => act({ kind: "time_penalty", seconds: custom })}>
                {tx("give")}
              </Button>
            </div>
          </div>
          <div className="flex flex-col gap-2.5">
            <span className="lc-field-label">{tx("other")}</span>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" icon={<Icon name="warning" />} disabled={dq} onClick={() => act({ kind: "warning" })}>
                {tx("warning")}
              </Button>
              <Button variant="secondary" disabled={dq} onClick={() => act({ kind: "pits" })}>
                {tx("pits")}
              </Button>
              <Button variant="danger" disabled={dq} onClick={() => setConfirmDq(true)}>
                {tx("dq")}
              </Button>
            </div>
          </div>
          {refused ? (
            <p role="alert" className="lc-body m-0 flex items-start gap-2 text-lc-loss">
              <Icon name="error" className="mt-0.5 shrink-0" />
              {tx("refused")}
            </p>
          ) : null}
          <div className="flex flex-col gap-1.5">
            <span className="lc-field-label">{theirs.length > 0 ? tx("log", { seconds: totalS }) : tx("logEmpty")}</span>
            {theirs.length > 0 ? (
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {theirs.map((c) => (
                  <li key={c.n} className="lc-body flex items-baseline gap-3">
                    <span className="lc-mono w-[72px] shrink-0 text-lc-slate">{formatLapTime(Math.round(c.atS * 1000))}</span>
                    <span>{label(c)}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      </Modal>
      <ConfirmDialog
        open={open && confirmDq}
        title={tx("confirmDq", { name: driver?.name ?? "" })}
        confirmLabel={tx("confirmDqButton")}
        cancelLabel={tx("keepRacing")}
        icon={<Icon name="warning" />}
        onCancel={() => setConfirmDq(false)}
        onConfirm={() => {
          setConfirmDq(false);
          act({ kind: "dq" });
        }}
      >
        {tx("confirmDqBody")}
      </ConfirmDialog>
    </>
  );
}
