"use client";

import { useEffect } from "react";
// In the page's own bundle, not loaded when needed: an error from a chunk that failed to load (a tab left open over a
// deploy, or offline) would fail this one too and leave no way home. SiteNotice is small; its key handling, the code
// that weighs, is loaded on its own (SiteNoticeNav)
import { SiteNotice } from "@/components/home/SiteNotice";

/** A page around the game that failed while drawing (the game's own failures go to play/error.tsx) */
export default function SiteError({ error }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return <SiteNotice notice="error" />;
}
