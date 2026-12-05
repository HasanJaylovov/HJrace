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
/**
 * Entries of layers closed from inside the game, about to be taken off. They go a moment later, in one step, so a
 * layer opening meanwhile takes one over instead of pushing a new one: a back still pending when a push lands is
 * resolved from where it was called, and would leave the new layer's entry ahead of the page (React's development
 * remount does exactly this).
 */
let spare = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let listening = false;

function onPopState(): void {
  if (ownPops > 0) {
    ownPops--;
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
  ownPops++;
  window.history.go(-n);
}

/** Opens a layer that the next Back closes (calling `onBack`); the function returned takes it off when it closes itself */
export function openBackLayer(onBack: () => void): () => void {
  const layer: Layer = { onBack, popped: false };
  if (!listening) {
    window.addEventListener("popstate", onPopState);
    listening = true;
  }
  layers.push(layer);
  if (spare > 0) {
    // An entry a closed layer left, not yet taken off: this layer takes it over
    spare--;
  } else {
    try {
      window.history.pushState({ lcBack: true }, "");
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
