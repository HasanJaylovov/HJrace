"use client";

/**
 * Replay clip export: a button on the replay bar, and the dialog it opens. The player picks a length ending at the
 * playhead; the drive plays that stretch frame by frame off the clock (drive-session.ts recordClip) and each frame is
 * encoded (replay-clip/clip-export.ts, loaded only now). Then the file is shared where the browser can share files
 * (phones), or saved. The button shows only where the browser encodes a video (clip-codec.ts).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, Meter, Modal, Segmented } from "@/components/ui";
import { Icon } from "@/components/ui/icons/Icon";
import { isTouchDevice } from "@/lib/input/touch-input";
import { chooseClipFormat, CLIP_FPS, CLIP_HEIGHT, clipExportAvailable, clipSize, type ClipFormat } from "@/lib/replay-clip/clip-codec";
import { clipFrameCount, type ClipSink } from "@/lib/replay-clip/clip-sink";

/** Clip lengths offered (s), each ending at the playhead */
const LENGTHS = [10, 20, 30] as const;

export interface ClipExportProps {
  /** The replay's recorded span and where the playhead is (s) */
  startS: number;
  timeS: number;
  /** The drive's clip recorder (drive-session.ts recordClip) */
  record: (sink: ClipSink) => (() => void) | null;
  /** The drawing buffer's height (px) */
  drawHeight: () => number;
  trackId: string;
  /** The dialog is open: the replay bar's keys stand aside */
  onOpenChange: (open: boolean) => void;
}

type Stage =
  | { kind: "setup" }
  | { kind: "recording"; done: number; total: number }
  | { kind: "finishing" }
  | { kind: "ready"; file: File; url: string }
  | { kind: "stopped" }
  | { kind: "failed" };

/** The clip's size and rate here: 1080p60 on a desktop, 720p30 on a phone or tablet */
function clipTarget(drawHeight: number) {
  const touch = isTouchDevice();
  return { ...clipSize(drawHeight, touch ? CLIP_HEIGHT.touch : CLIP_HEIGHT.desktop), fps: touch ? CLIP_FPS.touch : CLIP_FPS.desktop };
}

/** The format the browser encodes at the clip's size, or null; asked once as the replay opens */
function useClipFormat(drawHeight: () => number): ClipFormat | null {
  const [format, setFormat] = useState<ClipFormat | null>(null);
  const heightRef = useRef(drawHeight);
  heightRef.current = drawHeight;
  useEffect(() => {
    if (!clipExportAvailable()) return;
    let live = true;
    const { width, height, fps } = clipTarget(heightRef.current());
    void chooseClipFormat(width, height, fps).then((f) => {
      if (live) setFormat(f);
    });
    return () => {
      live = false;
    };
  }, []);
  return format;
}

const shareable = (file: File): boolean => {
  try {
    return typeof navigator.share === "function" && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
};

export function ClipExportButton(props: ClipExportProps) {
  const tx = useTranslations("hud.replayBar.clip");
  const format = useClipFormat(props.drawHeight);
  const [open, setOpen] = useState(false);
  const { onOpenChange } = props;
  const setOpenBoth = useCallback(
    (next: boolean) => {
      setOpen(next);
      onOpenChange(next);
    },
    [onOpenChange]
  );
  if (!format) return null;
  return (
    <>
      <Button variant="secondary" size="sm" icon={<Icon name="download" />} onClick={() => setOpenBoth(true)} title={tx("buttonTitle")}>
        {tx("button")}
      </Button>
      {open ? <ClipExportDialog {...props} format={format} onClose={() => setOpenBoth(false)} /> : null}
    </>
  );
}

function ClipExportDialog({ startS, timeS, record, trackId, format, onClose }: ClipExportProps & { format: ClipFormat; onClose: () => void }) {
  const tx = useTranslations("hud.replayBar.clip");
  // The stretch ends where the playhead was as the dialog opened (the replay waits under it)
  const [endS] = useState(timeS);
  const availableS = Math.max(0, endS - startS);
  const lengths = useMemo(() => {
    const fit = LENGTHS.filter((s) => s <= availableS + 0.5);
    return fit.length ? fit.map((s) => ({ s, label: tx("seconds", { seconds: s }) })) : [{ s: Math.max(1, Math.floor(availableS)), label: tx("seconds", { seconds: Math.max(1, Math.floor(availableS)) }) }];
  }, [availableS, tx]);
  const [lengthS, setLengthS] = useState<number>(() => lengths[Math.min(1, lengths.length - 1)].s);
  const [stage, setStage] = useState<Stage>({ kind: "setup" });
  const stopRef = useRef<(() => void) | null>(null);
  const encoderRef = useRef<{ cancel(): void } | null>(null);
  const urlRef = useRef<string | null>(null);

  // Closed or gone mid-clip: the drive and the encoder stop, the file's URL goes
  useEffect(
    () => () => {
      stopRef.current?.();
      encoderRef.current?.cancel();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    []
  );

  const start = useCallback(async () => {
    const clipStartS = Math.max(startS, endS - lengthS);
    const total = clipFrameCount(clipStartS, endS, format.fps);
    setStage({ kind: "recording", done: 0, total });
    let encoder: import("@/lib/replay-clip/clip-export").ClipEncoder;
    let fileName: string;
    try {
      const mod = await import("@/lib/replay-clip/clip-export");
      encoder = new mod.ClipEncoder(format);
      fileName = mod.clipFileName(trackId, format.ext);
    } catch {
      setStage({ kind: "failed" });
      return;
    }
    encoderRef.current = encoder;
    let shown = 0;
    const stop = record({
      startS: clipStartS,
      endS,
      fps: format.fps,
      frame: (canvas, index) => {
        encoder.frame(canvas, index);
        // A few updates a second are enough for the bar
        if (index - shown >= format.fps / 6 || index === total - 1) {
          shown = index;
          setStage({ kind: "recording", done: index + 1, total });
        }
      },
      busy: () => encoder.busy(),
      done: () => {
        stopRef.current = null;
        setStage({ kind: "finishing" });
        void encoder.finish().then(
          (blob) => {
            encoderRef.current = null;
            const file = new File([blob], fileName, { type: format.mime });
            const url = URL.createObjectURL(file);
            urlRef.current = url;
            setStage({ kind: "ready", file, url });
          },
          () => setStage({ kind: "failed" })
        );
      },
      aborted: () => {
        stopRef.current = null;
        const failed = encoder.error !== null;
        encoder.cancel();
        encoderRef.current = null;
        setStage({ kind: failed ? "failed" : "stopped" });
      },
    });
    if (!stop) {
      encoder.cancel();
      encoderRef.current = null;
      setStage({ kind: "failed" });
      return;
    }
    stopRef.current = stop;
  }, [startS, endS, lengthS, format, record, trackId]);

  const cancel = useCallback(() => {
    stopRef.current?.();
    onClose();
  }, [onClose]);

  const save = useCallback((file: File, url: string) => {
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, []);

  const share = useCallback(
    (file: File, url: string) => {
      void navigator.share({ files: [file], title: tx("shareTitle") }).catch((err: unknown) => {
        // Dismissed by the player: nothing to do. Refused (no gesture left, too large): saved instead
        if ((err as { name?: string })?.name !== "AbortError") save(file, url);
      });
    },
    [save, tx]
  );

  const busy = stage.kind === "recording" || stage.kind === "finishing";
  const quality = tx("quality", { height: format.height, fps: format.fps, container: format.container.toUpperCase() });

  return (
    <Modal open onClose={cancel} title={tx("title")} size="md">
      {stage.kind === "setup" ? (
        <>
          <p className="m-0 text-[14px] text-lc-fog">{tx("intro")}</p>
          <Segmented
            aria-label={tx("length")}
            options={lengths.map((l) => ({ id: String(l.s), label: l.label }))}
            value={String(lengthS)}
            onChange={(id) => setLengthS(Number(id))}
            fill
          />
          <p className="lc-mono m-0 text-[12px] text-lc-fog">{quality}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={cancel}>
              {tx("cancel")}
            </Button>
            <Button variant="primary" size="sm" icon={<Icon name="download" />} onClick={() => void start()} data-nav-default="">
              {tx("export")}
            </Button>
          </div>
        </>
      ) : null}
      {busy ? (
        <>
          <Meter
            role="progressbar"
            label={stage.kind === "finishing" ? tx("finishing") : tx("recording")}
            value={stage.kind === "recording" ? stage.done / Math.max(1, stage.total) : 1}
            stacked
          />
          <p className="m-0 text-[13px] text-lc-fog">{tx("recordingNote")}</p>
          <div className="flex justify-end">
            <Button variant="secondary" size="sm" onClick={cancel} data-nav-default="">
              {tx("cancel")}
            </Button>
          </div>
        </>
      ) : null}
      {stage.kind === "ready" ? (
        <>
          <p className="m-0 text-[14px] text-lc-chalk">{tx("ready", { size: (stage.file.size / 1_048_576).toFixed(1) })}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={onClose}>
              {tx("close")}
            </Button>
            {shareable(stage.file) ? (
              <Button variant="secondary" size="sm" icon={<Icon name="share" />} onClick={() => share(stage.file, stage.url)}>
                {tx("share")}
              </Button>
            ) : null}
            <Button variant="primary" size="sm" icon={<Icon name="download" />} onClick={() => save(stage.file, stage.url)} data-nav-default="">
              {tx("save")}
            </Button>
          </div>
        </>
      ) : null}
      {stage.kind === "stopped" || stage.kind === "failed" ? (
        <>
          <p className="m-0 text-[14px] text-lc-chalk">{stage.kind === "stopped" ? tx("stopped") : tx("failed")}</p>
          <div className="flex justify-end">
            <Button variant="secondary" size="sm" onClick={onClose} data-nav-default="">
              {tx("close")}
            </Button>
          </div>
        </>
      ) : null}
    </Modal>
  );
}
