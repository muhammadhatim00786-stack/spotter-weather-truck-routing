import type { RiskLevel } from './riskEngine';

export type HazardBeepSeverity = 'Moderate' | 'High' | 'Severe' | 'No Travel' | 'OffRoute';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctor();
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => undefined);
  }
  return sharedAudioCtx;
}

/**
 * Unlocks Web Audio API on an explicit user gesture (such as clicking "Start Direction")
 * so subsequent automatic GPS hazard alarms play cleanly without autoplay blocking.
 */
export function primeHazardAudio(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => undefined);
  }
}

interface BeepStep {
  freqHz: number;
  startSec: number;
  durationSec: number;
  gain: number;
  type: OscillatorType;
}

const BEEP_PATTERNS: Record<HazardBeepSeverity, BeepStep[]> = {
  Moderate: [
    { freqHz: 740, startSec: 0, durationSec: 0.18, gain: 0.48, type: 'triangle' },
    { freqHz: 920, startSec: 0.22, durationSec: 0.2, gain: 0.52, type: 'triangle' },
  ],
  High: [
    { freqHz: 880, startSec: 0, durationSec: 0.18, gain: 0.62, type: 'sawtooth' },
    { freqHz: 660, startSec: 0.2, durationSec: 0.18, gain: 0.62, type: 'sawtooth' },
    { freqHz: 880, startSec: 0.4, durationSec: 0.22, gain: 0.65, type: 'sawtooth' },
  ],
  Severe: [
    { freqHz: 1040, startSec: 0, durationSec: 0.16, gain: 0.72, type: 'square' },
    { freqHz: 720, startSec: 0.18, durationSec: 0.16, gain: 0.72, type: 'square' },
    { freqHz: 1040, startSec: 0.36, durationSec: 0.16, gain: 0.75, type: 'square' },
    { freqHz: 720, startSec: 0.54, durationSec: 0.22, gain: 0.75, type: 'square' },
  ],
  'No Travel': [
    { freqHz: 1180, startSec: 0, durationSec: 0.18, gain: 0.82, type: 'square' },
    { freqHz: 640, startSec: 0.2, durationSec: 0.18, gain: 0.82, type: 'square' },
    { freqHz: 1180, startSec: 0.4, durationSec: 0.18, gain: 0.85, type: 'square' },
    { freqHz: 640, startSec: 0.6, durationSec: 0.24, gain: 0.85, type: 'square' },
  ],
  OffRoute: [
    { freqHz: 660, startSec: 0, durationSec: 0.16, gain: 0.58, type: 'sawtooth' },
    { freqHz: 500, startSec: 0.18, durationSec: 0.22, gain: 0.58, type: 'sawtooth' },
  ],
};

const activeOscillators = new Set<OscillatorNode>();
let activeAlarmTimer: ReturnType<typeof setInterval> | null = null;
let activeAlarmSeverity: HazardBeepSeverity | null = null;
let alarmSessionSeq = 0;

function getMasterOutput(ctx: AudioContext): AudioNode {
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.setValueAtTime(-16, ctx.currentTime);
  compressor.knee.setValueAtTime(12, ctx.currentTime);
  compressor.ratio.setValueAtTime(6, ctx.currentTime);
  compressor.attack.setValueAtTime(0.003, ctx.currentTime);
  compressor.release.setValueAtTime(0.15, ctx.currentTime);
  compressor.connect(ctx.destination);
  return compressor;
}

function schedulePattern(ctx: AudioContext, severity: HazardBeepSeverity): void {
  const pattern = BEEP_PATTERNS[severity] ?? BEEP_PATTERNS.High;
  const master = getMasterOutput(ctx);
  const now = ctx.currentTime + 0.02;

  for (const step of pattern) {
    const osc = ctx.createOscillator();
    const gainNode = ctx.createGain();
    osc.type = step.type;
    osc.frequency.setValueAtTime(step.freqHz, now + step.startSec);

    gainNode.gain.setValueAtTime(0.0001, now + step.startSec);
    gainNode.gain.exponentialRampToValueAtTime(
      step.gain,
      now + step.startSec + 0.015
    );
    gainNode.gain.exponentialRampToValueAtTime(
      0.0001,
      now + step.startSec + step.durationSec
    );

    osc.connect(gainNode);
    gainNode.connect(master);

    activeOscillators.add(osc);
    osc.onended = () => {
      activeOscillators.delete(osc);
      try {
        osc.disconnect();
        gainNode.disconnect();
      } catch {
        // Ignore already-disconnected nodes
      }
    };

    osc.start(now + step.startSec);
    osc.stop(now + step.startSec + step.durationSec + 0.02);
  }
}

export function playHazardBeep(severity: HazardBeepSeverity): boolean {
  const ctx = getAudioContext();
  if (!ctx) return false;
  const seqAtCall = alarmSessionSeq;

  if (ctx.state === 'suspended') {
    void ctx
      .resume()
      .then(() => {
        // Only play if the alarm wasn't explicitly stopped while resuming
        if (seqAtCall === alarmSessionSeq) {
          schedulePattern(ctx, severity);
        }
      })
      .catch(() => undefined);
    return true;
  }

  schedulePattern(ctx, severity);
  return true;
}

/**
 * Starts a loud continuous repeating alarm loop until explicitly stopped via
 * stopContinuousHazardAlarm() by the driver or once the hazard clears.
 */
export function startContinuousHazardAlarm(severity: HazardBeepSeverity): boolean {
  if (activeAlarmTimer !== null && activeAlarmSeverity === severity) {
    return true;
  }
  stopContinuousHazardAlarm();
  activeAlarmSeverity = severity;
  const played = playHazardBeep(severity);
  activeAlarmTimer = setInterval(() => {
    if (activeAlarmSeverity) {
      playHazardBeep(activeAlarmSeverity);
    }
  }, 950);
  return played;
}

export function stopContinuousHazardAlarm(): void {
  alarmSessionSeq += 1;
  if (activeAlarmTimer !== null) {
    clearInterval(activeAlarmTimer);
    activeAlarmTimer = null;
  }
  activeAlarmSeverity = null;
  for (const osc of activeOscillators) {
    try {
      osc.stop(0);
      osc.disconnect();
    } catch {
      // Ignore oscillators already stopped
    }
  }
  activeOscillators.clear();
}

export function isHazardAlarmRinging(): boolean {
  return activeAlarmTimer !== null;
}

/**
 * Plays a gentle ascending two-tone confirmation chime when all hazards ahead clear.
 */
export function playAllClearChime(): boolean {
  const ctx = getAudioContext();
  if (!ctx) return false;
  const triggerNotes = () => {
    const now = ctx.currentTime + 0.02;
    const notes = [
      { freqHz: 523.25, startSec: 0, durationSec: 0.14, gain: 0.3 },
      { freqHz: 659.25, startSec: 0.15, durationSec: 0.24, gain: 0.34 },
    ];
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freqHz, now + n.startSec);
      g.gain.setValueAtTime(0.0001, now + n.startSec);
      g.gain.exponentialRampToValueAtTime(n.gain, now + n.startSec + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, now + n.startSec + n.durationSec);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now + n.startSec);
      osc.stop(now + n.startSec + n.durationSec + 0.02);
    }
  };

  if (ctx.state === 'suspended') {
    void ctx.resume().then(triggerNotes).catch(() => undefined);
  } else {
    triggerNotes();
  }
  return true;
}

export function isHazardAlertLevel(
  level: RiskLevel
): level is 'Moderate' | 'High' | 'Severe' | 'No Travel' {
  return (
    level === 'Moderate' ||
    level === 'High' ||
    level === 'Severe' ||
    level === 'No Travel'
  );
}

export async function requestBrowserNotificationPermission(): Promise<void> {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission === 'default') {
    try {
      await Notification.requestPermission();
    } catch {
      // Ignore permission rejection
    }
  }
}

export function sendHazardBrowserNotification(title: string, body: string): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    new Notification(title, {
      body,
      tag: 'safehaul-hazard-alert',
      requireInteraction: false,
    });
  } catch {
    // Some browsers disallow Notification constructor outside SW
  }
}
