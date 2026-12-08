"use client";

/**
 * Exporting an online race's results for a league (results-export.ts): a JSON file with every lap and race control
 * call, a CSV for spreadsheets, or a table to paste into Discord. All made in this browser; nothing is uploaded.
 */
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { t as tr } from "@/i18n/runtime";
import { Button, Modal } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { resultsCsv, resultsDiscord, resultsFileName, type DiscordLabels, type ResultsFile } from "@/lib/net/results-export";

/** Makes the results file as it stands now; null when there is nothing to export */
export type ResultsExporter = () => ResultsFile | null;

function download(text: string, type: string, fileName: string): boolean {
  try {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

/** The Discord post's words in the player's language */
const discordLabels = (): DiscordLabels => ({
  title: tr("hud.raceResults.export.discordTitle"),
  provisional: tr("hud.raceResults.provisional"),
  dnf: tr("hud.raceResults.dnf"),
  dsq: tr("hud.raceResults.dsq"),
  running: tr("hud.raceResults.running"),
  laps: (count) => tr("hud.raceResults.laps", { count }),
  minutes: (count) => tr("hud.raceResults.export.discordMinutes", { count }),
  lapsDown: (count) => tr("hud.raceResults.lapsDown", { count }),
  penalty: (seconds) => tr("hud.raceResults.export.discordPenalty", { seconds }),
  fastestLap: tr("hud.raceResults.fastestLap"),
});

type Status = { kind: "idle" } | { kind: "copied" } | { kind: "failed"; what: "copy" | "download" };

export function ResultsExportDialog({ open, onClose, exporter }: { open: boolean; onClose: () => void; exporter: ResultsExporter }) {
  const tx = useTranslations("hud.raceResults.export");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [file, setFile] = useState<ResultsFile | null>(null);

  // The file as it stands when the dialog opens (results still coming in are taken again on each press)
  useEffect(() => {
    if (!open) return;
    setStatus({ kind: "idle" });
    setFile(exporter());
  }, [open, exporter]);

  const fresh = () => {
    const next = exporter();
    setFile(next);
    return next;
  };
  const saveJson = () => {
    const f = fresh();
    if (f && !download(`${JSON.stringify(f, null, 2)}\n`, "application/json", resultsFileName(f, "json"))) setStatus({ kind: "failed", what: "download" });
  };
  const saveCsv = () => {
    const f = fresh();
    // A byte-order mark so spreadsheet apps read names in any script as UTF-8
    if (f && !download(`\uFEFF${resultsCsv(f)}`, "text/csv;charset=utf-8", resultsFileName(f, "csv"))) setStatus({ kind: "failed", what: "download" });
  };
  const copyDiscord = () => {
    const f = fresh();
    if (!f) return;
    const text = resultsDiscord(f, discordLabels());
    const clip = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (!clip) {
      setStatus({ kind: "failed", what: "copy" });
      return;
    }
    clip.writeText(text).then(
      () => setStatus({ kind: "copied" }),
      () => setStatus({ kind: "failed", what: "copy" })
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      title={tx("title")}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {tx("done")}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="lc-body m-0">{tx("body")}</p>
        {file && !file.session.final ? (
          <p className="lc-body m-0 flex items-start gap-2 text-lc-info">
            <Icon name="info" className="mt-0.5 shrink-0" />
            {tx("provisional")}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" icon={<Icon name="download" />} disabled={!file} onClick={saveJson}>
            {tx("json")}
          </Button>
          <Button variant="secondary" icon={<Icon name="download" />} disabled={!file} onClick={saveCsv}>
            {tx("csv")}
          </Button>
          <Button variant="secondary" icon={<Icon name={status.kind === "copied" ? "copied" : "copy"} />} disabled={!file} onClick={copyDiscord}>
            {status.kind === "copied" ? tx("copied") : tx("discord")}
          </Button>
        </div>
        {status.kind === "failed" ? (
          <p role="alert" className="lc-body m-0 flex items-start gap-2 text-lc-loss">
            <Icon name="error" className="mt-0.5 shrink-0" />
            {status.what === "copy" ? tx("copyFailed") : tx("downloadFailed")}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
