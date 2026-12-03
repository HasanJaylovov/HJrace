/**
 * Full screen on a desktop, from the pause menu, with the Keyboard Lock API holding Esc for the game.
 *
 * A page the Fullscreen API made full screen leaves it on Esc, before the game sees the key: Esc could no longer pause.
 * Where the browser has `navigator.keyboard.lock` (Chromium on desktop), the game asks for Esc alone while full screen:
 * Esc then reaches the game as it does in a window (pause / resume), and the browser shows its own "Press and hold Esc
 * to exit full screen" and still leaves full screen on a held Esc. No other key is asked for: Alt, Tab, the system's
 * shortcuts and the function keys stay the browser's and the system's. Elsewhere (Safari, Firefox) Esc leaves full
 * screen as it always has. The lock goes when full screen does, however it ends.
 *
 * F11 (the browser's own full screen) is not the Fullscreen API and keeps Esc for the page already; nothing here
 * touches it. Phones and tablets go full screen from the loading screen instead (install-app.ts).
 */
import { useEffect, useState } from "react";
import { isTouchDevice } from "@/lib/input/touch-input";

/** The keys the game asks the browser for while full screen: Esc only */
export const LOCKED_KEYS: readonly string[] = ["Escape"];

interface KeyboardLike {
  lock?: (codes?: string[]) => Promise<void>;
  unlock?: () => void;
}

const keyboardApi = (): KeyboardLike | null =>
  typeof navigator === "undefined" ? null : ((navigator as Navigator & { keyboard?: KeyboardLike }).keyboard ?? null);

/** The browser can hold Esc for the page while full screen */
export function keyboardLockSupported(): boolean {
  return typeof keyboardApi()?.lock === "function";
}

/** A desktop that can go full screen from the page (phones and tablets do it from the loading screen) */
export function desktopFullscreenAvailable(): boolean {
  try {
    return typeof document !== "undefined" && document.fullscreenEnabled === true && !isTouchDevice();
  } catch {
    return false;
  }
}

export const isFullscreen = (): boolean => typeof document !== "undefined" && Boolean(document.fullscreenElement);

/** Asks for Esc while full screen, lets it go otherwise; every refusal leaves the browser's own Esc */
function syncLock(): void {
  const kb = keyboardApi();
  if (!kb?.lock) return;
  try {
    if (isFullscreen()) void kb.lock([...LOCKED_KEYS]).catch(() => {});
    else kb.unlock?.();
  } catch {
    // A frame without the permission, an older build: Esc leaves full screen as before
  }
}

let watching = false;
/** Follows full screen for the page's life: locked on entering, unlocked on leaving (a held Esc, F11, the API) */
export function watchKeyboardLock(): void {
  if (watching || typeof document === "undefined") return;
  watching = true;
  document.addEventListener("fullscreenchange", syncLock);
}

/** Into full screen, or out of it; to be called inside a click (the browser refuses without one) */
export function toggleDesktopFullscreen(): void {
  watchKeyboardLock();
  try {
    if (isFullscreen()) {
      void Promise.resolve(document.exitFullscreen()).catch(() => {});
      return;
    }
    void Promise.resolve(document.documentElement.requestFullscreen({ navigationUI: "hide" })).catch(() => {
      // Refused (no user activation, a frame without the permission): the window stays as it is
    });
  } catch {
    // An older browser without the promise form: the window stays as it is
  }
}

/** Whether the page is full screen now, followed */
export function useFullscreen(): boolean {
  const [on, setOn] = useState(isFullscreen);
  useEffect(() => {
    const update = () => setOn(isFullscreen());
    document.addEventListener("fullscreenchange", update);
    update();
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);
  return on;
}
