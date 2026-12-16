import { EYE_BREAK_DURATION_MS, EYE_BREAK_INTERVAL_MS, INACTIVITY_PAUSE_MS } from "../constants";
import { BookReaderSettings } from "../types";

export class SessionTimer {
  private activeSeconds = 0;
  private lastActivityMs = Date.now();
  private windowFocused = true;
  private tickHandle: number | null = null;
  private onMinuteTick?: (deltaMinutes: number) => void;
  private accumulatedForFlush = 0;

  constructor(onMinuteTick?: (deltaMinutes: number) => void) {
    this.onMinuteTick = onMinuteTick;
  }

  start(): void {
    if (this.tickHandle !== null) return;
    this.lastActivityMs = Date.now();
    this.tickHandle = window.setInterval(() => {
      if (!this.windowFocused) return;
      if (Date.now() - this.lastActivityMs > INACTIVITY_PAUSE_MS) return;
      this.activeSeconds += 5;
      this.accumulatedForFlush += 5;
      if (this.accumulatedForFlush >= 60) {
        const mins = Math.floor(this.accumulatedForFlush / 60);
        this.accumulatedForFlush -= mins * 60;
        this.onMinuteTick?.(mins);
      }
    }, 5000);
  }

  recordActivity(): void {
    this.lastActivityMs = Date.now();
  }

  setFocused(focused: boolean): void {
    this.windowFocused = focused;
    if (focused) {
      this.lastActivityMs = Date.now();
    }
  }

  flushMinutes(): number {
    const mins = Math.round(this.accumulatedForFlush / 60);
    this.accumulatedForFlush = 0;
    return mins;
  }

  getSessionMinutes(): number {
    return Math.round(this.activeSeconds / 60);
  }

  stop(): void {
    if (this.tickHandle !== null) {
      window.clearInterval(this.tickHandle);
      this.tickHandle = null;
    }
  }
}

export class EyeBreakCueController {
  private elapsedActiveMs = 0;
  private lastTickMs = Date.now();
  private paused = false;
  private intervalHandle: number | null = null;
  private clearPulseHandle: number | null = null;
  private onTrigger: () => void;
  private onClear: () => void;

  constructor(onTrigger: () => void, onClear: () => void) {
    this.onTrigger = onTrigger;
    this.onClear = onClear;
  }

  setEnabled(enabled: boolean): void {
    if (enabled && this.intervalHandle === null) {
      this.lastTickMs = Date.now();
      this.intervalHandle = window.setInterval(() => {
        const now = Date.now();
        if (!this.paused) {
          this.elapsedActiveMs += now - this.lastTickMs;
          if (this.elapsedActiveMs >= EYE_BREAK_INTERVAL_MS) {
            this.elapsedActiveMs = 0;
            this.triggerCue();
          }
        }
        this.lastTickMs = now;
      }, 10000);
    } else if (!enabled && this.intervalHandle !== null) {
      window.clearInterval(this.intervalHandle);
      this.intervalHandle = null;
      this.onClear();
    }
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.lastTickMs = Date.now();
  }

  private triggerCue(): void {
    this.onTrigger();
    if (this.clearPulseHandle !== null) {
      window.clearTimeout(this.clearPulseHandle);
    }
    this.clearPulseHandle = window.setTimeout(() => {
      this.onClear();
      this.clearPulseHandle = null;
    }, EYE_BREAK_DURATION_MS);
  }

  destroy(): void {
    if (this.intervalHandle !== null) {
      window.clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
    if (this.clearPulseHandle !== null) {
      window.clearTimeout(this.clearPulseHandle);
      this.clearPulseHandle = null;
    }
  }
}

export class ZenModeController {
  private active = false;
  private chromeHidden = false;
  private fadeTimer: number | null = null;
  private onChromeVisibilityChange: (hidden: boolean) => void;

  constructor(onChromeVisibilityChange: (hidden: boolean) => void) {
    this.onChromeVisibilityChange = onChromeVisibilityChange;
  }

  isActive(): boolean {
    return this.active;
  }

  toggle(): boolean {
    this.setActive(!this.active);
    return this.active;
  }

  setActive(active: boolean): void {
    this.active = active;
    if (this.fadeTimer !== null) {
      window.clearTimeout(this.fadeTimer);
      this.fadeTimer = null;
    }
    if (active) {
      document.body.classList.add("br-zen-active");
      this.scheduleFade();
    } else {
      document.body.classList.remove("br-zen-active", "br-zen-faded");
      this.chromeHidden = false;
      this.onChromeVisibilityChange(false);
    }
  }

  notifyKeyboardReading(): void {
    if (!this.active) return;
    if (!this.chromeHidden && this.fadeTimer === null) {
      this.scheduleFade();
    }
  }

  revealTemporarily(): void {
    if (!this.active) return;
    document.body.classList.remove("br-zen-faded");
    this.chromeHidden = false;
    this.onChromeVisibilityChange(false);
    this.scheduleFade();
  }

  private scheduleFade(): void {
    if (this.fadeTimer !== null) window.clearTimeout(this.fadeTimer);
    this.fadeTimer = window.setTimeout(() => {
      if (!this.active) return;
      document.body.classList.add("br-zen-faded");
      this.chromeHidden = true;
      this.onChromeVisibilityChange(true);
      this.fadeTimer = null;
    }, 2000);
  }

  destroy(): void {
    this.setActive(false);
  }
}

export function applyViewportOverlayFilters(
  overlayEl: HTMLElement,
  settings: BookReaderSettings
): void {
  const brightness = Math.max(0.35, Math.min(1.0, settings.viewportBrightness));
  const warmth = Math.max(0, Math.min(0.65, settings.viewportWarmth));
  const dimAlpha = Number((1 - brightness).toFixed(3));
  overlayEl.style.setProperty("--br-dim-alpha", String(dimAlpha));
  overlayEl.style.setProperty("--br-warmth-alpha", String(warmth));
}

export function showOverlapContextLine(
  container: HTMLElement,
  yPx: number
): void {
  const existing = container.querySelector(".br-overlap-line");
  if (existing) existing.remove();

  const line = document.createElement("div");
  line.className = "br-overlap-line";
  line.style.top = `${Math.max(4, yPx)}px`;
  container.appendChild(line);

  window.setTimeout(() => {
    line.classList.add("br-overlap-line-fade");
    window.setTimeout(() => line.remove(), 350);
  }, 1500);
}
