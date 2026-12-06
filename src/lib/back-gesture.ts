"use client";

import { useEffect, useRef } from "react";
import { isTouchDevice } from "@/lib/input/touch-input";

/**
 * The system Back (Android's back gesture or button, and so the installed Android app's) closes what is open in the
 * game, as it would in a native app, instead of leaving the page: the pause menu resumes, Settings closes, a title
 * screen panel goes back to the title screen.
 *
 * Each open layer pushes a history entry on the page's own address (no URL change, so the app router only keeps its
 * state on it) and is closed when that entry is popped. Closed from inside the game instead (a button, Esc), it takes
 * its entry back off, and that pop is not taken for a Back. Layers stack: Settings over the pause menu goes first.
 *
 * Touch screens only (`isTouchDevice`): a desktop browser's Back keeps doing what it always did.
 */

interface Layer {
  onBack: () => void;
  /** Its entry has been popped (by a Back): nothing to take off when it closes */
  popped: boolean;
}

const layers: Layer[] = [];
/** Pops this module caused itself (a layer closed from inside the game), not to be taken for a Back */
let ownPops = 0;
const ownPopTimers: ReturnType<typeof setTimeout>[] = [];
/**
 * Entries of layers closed from inside the game, about to be taken off. They go a moment later, in one step, so a
 * layer opening meanwhile takes one over instead of pushing a new one: a back still pending when a push lands is
 * resolved from where it was called, and would leave the new layer's entry ahead of the page (React's development
 * remount does exactly this).
 */
let spare = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let listening = false;

interface BackState {
  lcBack?: boolean;
  lcBackRun?: number;
}

const currentBackState = (): { hasState: boolean; state: BackState | null } => {
  const hasState = "state" in window.history;
  const raw = hasState ? window.history.state : null;
  return { hasState, state: raw && typeof raw === "object" ? (raw as BackState) : null };
};

const isTopOurs = (): boolean => {
  const { hasState, state } = currentBackState();
  return !hasState || Boolean(state?.lcBack);
};

function onPopState(): void {
  if (ownPops > 0) {
    ownPops--;
    const timer = ownPopTimers.shift();
    if (timer) clearTimeout(timer);
    return;
  }
  const top = layers.pop();
  if (!top) return;
  top.popped = true;
  top.onBack();
}

function flushSpare(): void {
  flushTimer = null;
  if (spare <= 0) return;
  const n = spare;
  spare = 0;
  const { hasState, state } = currentBackState();
  if (hasState && !state?.lcBack) {
    // Another history entry sits on top of ours: leave navigation alone rather than undoing it
    return;
  }
  const pop = hasState && typeof state?.lcBackRun === "number" ? Math.min(n, state.lcBackRun) : n;
  if (pop <= 0) return;
  ownPops++;
  const timer = setTimeout(() => {
    const idx = ownPopTimers.indexOf(timer);
    if (idx >= 0) ownPopTimers.splice(idx, 1);
    if (ownPops > 0) ownPops--;
  }, 200);
  ownPopTimers.push(timer);
  try {
    window.history.go(-pop);
  } catch {
    const idx = ownPopTimers.indexOf(timer);
    if (idx >= 0) ownPopTimers.splice(idx, 1);
    clearTimeout(timer);
    if (ownPops > 0) ownPops--;
  }
}

/** Opens a layer that the next Back closes (calling `onBack`); the function returned takes it off when it closes itself */
export function openBackLayer(onBack: () => void): () => void {
  const layer: Layer = { onBack, popped: false };
  if (!listening) {
    window.addEventListener("popstate", onPopState);
    listening = true;
  }
  layers.push(layer);
  if (spare > 0 && isTopOurs()) {
    // An entry a closed layer left, not yet taken off: this layer takes it over
    spare--;
  } else {
    if (spare > 0) spare = 0;
    try {
      const { state } = currentBackState();
      const prevRun = state?.lcBack && typeof state.lcBackRun === "number" ? state.lcBackRun : 0;
      window.history.pushState({ lcBack: true, lcBackRun: prevRun + 1 }, "");
    } catch {
      // A sandboxed frame without history: Back does what the browser does
      layer.popped = true;
    }
  }
  return () => {
    const i = layers.indexOf(layer);
    if (i >= 0) layers.splice(i, 1);
    if (layer.popped) return;
    layer.popped = true;
    spare++;
    flushTimer ??= setTimeout(flushSpare, 0);
  };
}

/**
 * While `active`, the system Back calls `onBack` (which should close the layer) instead of leaving the page, on a touch
 * screen. `onBack` is read when the Back arrives, so it may change between renders.
 */
export function useBackGesture(active: boolean, onBack: () => void): void {
  const latest = useRef(onBack);
  useEffect(() => {
    latest.current = onBack;
  });
  useEffect(() => {
    if (!active || typeof window === "undefined" || !isTouchDevice()) return;
    return openBackLayer(() => latest.current());
  }, [active]);
}

/** For the verify suite: the layers open now, the pops still to be ignored and the entries about to be taken off */
export const backGestureState = () => ({ layers: layers.length, ownPops, spare });
