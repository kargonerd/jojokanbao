import { useEffect, useState } from "react";
import { create } from "zustand";
import type { JojoItemReadingMode } from "@jojo/content";

const MOBILE_HEADER_QUERY = "(max-width: 720px)";

interface MobileHeaderModeState {
  modes: readonly JojoItemReadingMode[];
  activeMode: JojoItemReadingMode | null;
  onChange: ((mode: JojoItemReadingMode) => void) | null;
  headerCount: number;
  setModeSwitcher: (
    modes: readonly JojoItemReadingMode[],
    activeMode: JojoItemReadingMode,
    onChange: (mode: JojoItemReadingMode) => void,
  ) => void;
  clearModeSwitcher: () => void;
  registerHeader: () => () => void;
}

export const useMobileHeaderModeStore = create<MobileHeaderModeState>((set) => ({
  modes: [],
  activeMode: null,
  onChange: null,
  headerCount: 0,
  setModeSwitcher: (modes, activeMode, onChange) => set({ modes, activeMode, onChange }),
  clearModeSwitcher: () => set({ modes: [], activeMode: null, onChange: null }),
  registerHeader: () => {
    set((state) => ({ headerCount: state.headerCount + 1 }));
    return () => {
      set((state) => ({ headerCount: Math.max(0, state.headerCount - 1) }));
    };
  },
}));

function detectMobileHeaderViewport(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia(MOBILE_HEADER_QUERY).matches;
}

export function useIsMobileHeaderViewport(): boolean {
  const [isMobile, setIsMobile] = useState(detectMobileHeaderViewport);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(MOBILE_HEADER_QUERY);
    const update = () => setIsMobile(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);

  return isMobile;
}
