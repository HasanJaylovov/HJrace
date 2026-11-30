"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { Button, SettingRow } from "@/components/ui";
import { ConnectedDevicesCard, detectedDevice, DeviceTiles, DEVICES } from "@/components/menu/steps/DeviceStep";
import { KeyboardSetup } from "@/components/menu/steps/KeyboardStep";
import { ControllerSetup } from "@/components/menu/steps/ControllerStep";
import { WheelSetup } from "@/components/menu/steps/WheelStep";
import { useGamepads } from "@/components/menu/useMenuNav";
import type { InputDevice } from "@/lib/input/device-input";
import { isTouchDevice } from "@/lib/input/touch-input";
import { touchPartsMoved } from "@/lib/settings/touch-parts";
import { tiltDeadZone, tiltRange, tiltSteer, touchInset, touchLayout, touchLift, touchMode, touchSize } from "../defs";
import { useSettingsEnv } from "../env";
import { SettingsCard } from "../fields";
import { TouchPlacement } from "../TouchPlacement";

/**
 * Settings > Controls > Device: the device the game drives with is chosen here and only here (bug F02: looking at
 * another device's tab never changes it)
 */
export function DeviceTab() {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.controls");
  const pads = useGamepads();
  return (
    <>
      <SettingsCard title={tx("activeDevice")}>
        <DeviceTiles
          choices={DEVICES}
          value={env.settings.device}
          detected={detectedDevice(pads)}
          onPick={(d) => env.update((s) => ({ ...s, device: d as InputDevice }))}
          first
        />
      </SettingsCard>
      <ConnectedDevicesCard />
      {env.onRunSetup ? (
        <SettingsCard title={tx("quickSetup")}>
          <SettingRow label={tx("runSetupWizard")}>
            <Button size="sm" variant="secondary" onClick={env.onRunSetup}>
              {tx("runSetup")}
            </Button>
          </SettingRow>
        </SettingsCard>
      ) : null}
    </>
  );
}

export const KeyboardTab = KeyboardSetup;
export const ControllerTab = ControllerSetup;
export const WheelTab = () => <WheelSetup first />;

export function TouchTab() {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.controls");
  const touch = env.settings.touch;
  // The live editor frames the touch controls only where they are up on this device
  const shown = touch.mode === "on" || (touch.mode === "auto" && isTouchDevice());
  return (
    <>
      <SettingsCard title={tx("touch")} rows={[touchMode, touchLayout, tiltSteer, tiltRange, tiltDeadZone]} first />
      <SettingsCard
        title={tx("touchPlacement.title")}
        rows={[touchSize, touchInset, touchLift]}
        extraReset={{
          changed: touchPartsMoved(touch.parts),
          reset: () => env.update((s) => ({ ...s, touch: { ...s.touch, parts: {} } })),
        }}
        resetWhat={tx("touchPlacement.resetWhat")}
      >
        <TouchPlacement />
        {env.onEditHudLayout && shown ? (
          <SettingRow label={tx("touchPlacement.edit")} hint={tx("touchPlacement.editHint")}>
            <Button size="sm" variant="secondary" onClick={() => env.onEditHudLayout?.({ category: "controls", tab: "touch" })}>
              {tx("touchPlacement.editButton")}
            </Button>
          </SettingRow>
        ) : null}
      </SettingsCard>
    </>
  );
}
