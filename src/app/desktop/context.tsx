"use client";

import { createContext, useContext } from "react";
import type {
  CeremonyEvent,
  CharacterData,
  ConfirmOptions,
  MasterItem,
  PageKey,
  PromptOptions,
  SettingsState,
  SettingsTab,
  ToastKind,
} from "./types";

export interface DesktopContextValue {
  page: PageKey;
  navigate: (page: PageKey) => void;
  openSettings: (tab?: SettingsTab) => void;
  settingsTab: SettingsTab;
  setSettingsTab: (tab: SettingsTab) => void;

  masters: MasterItem[];
  activeMasterId: string | null;
  activeMaster: MasterItem | undefined;
  intimacyLabel: string;
  settings: SettingsState | null;
  character: CharacterData | null;

  /** Re-read masters / active master / settings / character after any mutation. */
  refreshShell: () => Promise<void>;

  toast: (text: string, kind?: ToastKind) => void;
  openPalette: () => void;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  prompt: (opts: PromptOptions) => Promise<string | null>;
  openLightbox: (url: string) => void;
  showCeremony: (event: CeremonyEvent) => void;

  uiScale: number;
  setUiScale: (value: number) => void;
  rpEnabled: boolean;

  /** Onboarding layout is a special mode of MastersPage. */
  onboarding: boolean;
  completeOnboarding: () => Promise<void>;
}

export const DesktopContext = createContext<DesktopContextValue | null>(null);

export function useDesktop(): DesktopContextValue {
  const ctx = useContext(DesktopContext);
  if (!ctx) throw new Error("useDesktop must be used inside DesktopContext.Provider");
  return ctx;
}
