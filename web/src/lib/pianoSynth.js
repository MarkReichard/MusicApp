/**
 * Piano synthesis via the Salamander Grand Piano samples (smplr / SplendidGrandPiano).
 *
 * Manages a single shared AudioContext + SplendidGrandPiano instance for the
 * whole app. All functions degrade gracefully to additive synthesis when samples
 * haven't loaded yet (e.g. on the first render before network fetch completes).
 *
 * Call `loadPiano()` once during app initialisation so samples are ready by the
 * time the user first interacts.
 */

import { SplendidGrandPiano, Soundfont } from 'smplr';
import { CONCERT_A_HZ, CONCERT_A_MIDI, SEMITONES_PER_OCTAVE, midiToFrequencyHz, CADENCE_CHORD_OFFSETS, TRIAD_INTERVALS, MASTER_VOLUME, METRONOME_BASE_CLICK_GAIN } from './musicTheory';

// Values are General MIDI instrument names from the gleitz/midi-js-soundfonts
// set loaded by smplr's Soundfont — see SOUNDFONT_INSTRUMENTS in smplr for the full list.
export const INSTRUMENT_OPTIONS = [
  // Pianos & keys
  { value: 'acoustic_grand_piano', label: 'Grand Piano' },
  { value: 'bright_acoustic_piano',label: 'Bright Piano' },
  { value: 'electric_piano_1',     label: 'Electric Piano' },
  { value: 'honkytonk_piano',      label: 'Honky-Tonk Piano' },
  { value: 'harpsichord',          label: 'Harpsichord' },
  { value: 'clavinet',             label: 'Clavinet' },
  // Organ & accordion
  { value: 'drawbar_organ',        label: 'Organ' },
  { value: 'church_organ',         label: 'Church Organ' },
  { value: 'accordion',            label: 'Accordion' },
  { value: 'harmonica',            label: 'Harmonica' },
  // Guitar
  { value: 'acoustic_guitar_nylon',label: 'Nylon Guitar' },
  { value: 'acoustic_guitar_steel',label: 'Steel Guitar' },
  { value: 'electric_guitar_clean',label: 'Electric Guitar' },
  { value: 'overdriven_guitar',    label: 'Overdriven Guitar' },
  { value: 'distortion_guitar',    label: 'Distortion Guitar' },
  { value: 'banjo',                label: 'Banjo' },
  { value: 'sitar',                label: 'Sitar' },
  // Bass
  { value: 'acoustic_bass',        label: 'Upright Bass' },
  { value: 'electric_bass_finger', label: 'Electric Bass' },
  { value: 'synth_bass_1',         label: 'Synth Bass' },
  // Strings
  { value: 'violin',               label: 'Violin' },
  { value: 'viola',                label: 'Viola' },
  { value: 'cello',                label: 'Cello' },
  { value: 'contrabass',           label: 'Contrabass' },
  { value: 'string_ensemble_1',    label: 'String Ensemble' },
  { value: 'pizzicato_strings',    label: 'Pizzicato Strings' },
  { value: 'orchestral_harp',      label: 'Harp' },
  // Brass
  { value: 'trumpet',              label: 'Trumpet' },
  { value: 'trombone',             label: 'Trombone' },
  { value: 'french_horn',          label: 'French Horn' },
  { value: 'tuba',                 label: 'Tuba' },
  { value: 'brass_section',        label: 'Brass Section' },
  // Reed & woodwind
  { value: 'soprano_sax',          label: 'Soprano Sax' },
  { value: 'alto_sax',             label: 'Alto Sax' },
  { value: 'clarinet',             label: 'Clarinet' },
  { value: 'oboe',                 label: 'Oboe' },
  { value: 'bassoon',              label: 'Bassoon' },
  // Pipe
  { value: 'flute',                label: 'Flute' },
  { value: 'piccolo',              label: 'Piccolo' },
  { value: 'recorder',             label: 'Recorder' },
  { value: 'pan_flute',            label: 'Pan Flute' },
  // Mallet & chromatic percussion
  { value: 'marimba',              label: 'Marimba' },
  { value: 'xylophone',            label: 'Xylophone' },
  { value: 'vibraphone',           label: 'Vibraphone' },
  { value: 'glockenspiel',         label: 'Glockenspiel' },
  { value: 'kalimba',              label: 'Kalimba' },
  // Synth & voice
  { value: 'lead_1_square',        label: 'Synth Lead' },
  { value: 'synth_strings_1',      label: 'Synth Strings' },
  { value: 'choir_aahs',           label: 'Choir' },
  { value: 'voice_oohs',           label: 'Voice (Oohs)' },
];

// ── Singleton state ────────────────────────────────────────────────────────────
let _ctx = null;
let _piano = null;
let _loadPromise = null;
let _loadedInstrument = null;
let _clickBuffer = null;
/** All stop-handles for currently scheduled/playing notes. */
const _activeStops = new Set();

// ── Constants ──────────────────────────────────────────────────────────────────
const NEAR_ZERO           = 0.0001;
const NOTE_START_OFFSET_S = 0.01;   // tiny lookahead to avoid AudioContext click

// Feedback tones (always synthesised — no need for samples)
const BING_FREQ_HZ    = 1047;       // C6
const BING_DURATION_S = 0.9;
const BUZZ_FREQ_HZ    = 160;
const BUZZ_DURATION_S = 0.45;
const SHARP_BEEP_FREQ_HZ     = 1400; // high-pitched, distinct from the low flat buzz
const SHARP_BEEP_DURATION_S  = 0.11;
const SHARP_BEEP_GAP_S       = 0.09;
const CLICK_DURATION_S = 0.024;

// ── Context management ─────────────────────────────────────────────────────────

function getOrCreateContext() {
  if (!_ctx || _ctx.state === 'closed') {
    _ctx = new AudioContext();
  }
  if (_ctx.state === 'suspended') {
    _ctx.resume().catch(() => undefined);
  }
  return _ctx;
}

export function getPianoAudioContext() {
  return getOrCreateContext();
}

/**
 * Immediately stops all notes currently playing or scheduled on the shared
 * smplr piano instance. Safe to call at any time.
 */
export function stopAllNotes() {
  for (const stop of _activeStops) {
    try { stop(); } catch { /* ignore */ }
  }
  _activeStops.clear();
  // Also tell smplr to stop active voices (belt-and-suspenders).
  if (_piano && typeof _piano.stop === 'function') {
    try { _piano.stop(); } catch { /* ignore */ }
  }
}

// ── Piano loading ──────────────────────────────────────────────────────────────

/**
 * Begins loading the Salamander Grand Piano samples.
 * Safe to call multiple times — subsequent calls return the same Promise.
 * Call once in App on mount so samples are ready before the user plays anything.
 *
 * @returns {Promise<SplendidGrandPiano>}
 */
export function loadPiano() {
  if (_loadPromise) return _loadPromise;
  const ctx = getOrCreateContext();
  const piano = new SplendidGrandPiano(ctx);
  _loadPromise = piano.load
    .then(() => {
      _piano = piano;
      _loadedInstrument = 'acoustic_grand_piano';
      return piano;
    });
  return _loadPromise;
}

/**
 * Switches the playback instrument to any Soundfont instrument name.
 *
 * @param {string} instrumentName  e.g. 'flute', 'violin', 'acoustic_grand_piano'
 * @returns {Promise<void>}
 */
export async function loadInstrument(instrumentName) {
  if (_loadedInstrument === instrumentName && _piano) {
    return; // already loaded, nothing to do
  }
  _piano = null; // use fallback while loading
  _loadPromise = null;
  _loadedInstrument = null;
  const ctx = getOrCreateContext();
  const sf = new Soundfont(ctx, { instrument: instrumentName });
  await sf.load;
  _piano = sf;
  _loadedInstrument = instrumentName;
  _loadPromise = Promise.resolve(sf);
}

// ── Internal helpers ───────────────────────────────────────────────────────────

function freqToMidi(freq) {
  return Math.round(CONCERT_A_MIDI + SEMITONES_PER_OCTAVE * Math.log2(freq / CONCERT_A_HZ));
}

function freqToMidiWithDetune(freq) {
  const exactMidi = CONCERT_A_MIDI + SEMITONES_PER_OCTAVE * Math.log2(freq / CONCERT_A_HZ);
  const midi = Math.round(exactMidi);
  const detuneCents = (exactMidi - midi) * 100;
  return { midi, detuneCents };
}

/**
 * Maps our typical gain range (0.08–0.18 → velocity 56–126).
 * Formula: gain × 700, clamped to [1, 127].
 */
function gainToVelocity(peakGain) {
  return Math.max(1, Math.min(127, Math.round(peakGain * 700)));
}

/**
 * Translates a future AudioContext time expressed relative to `externalCtx`
 * into the equivalent absolute time in the shared `_ctx`.
 */
function translateTime(startAt, externalCtx) {
  const offset = startAt - externalCtx.currentTime;
  return _ctx.currentTime + Math.max(0, offset);
}

// ── Public API ─────────────────────────────────────────────────────────────────

/**
 * Schedules a piano note at a future time expressed relative to `externalCtx`.
 *
 * @param {AudioContext} externalCtx  Caller's reference context (used only for time translation)
 * @param {number}       freq         Frequency in Hz
 * @param {number}       startAt      Absolute time in `externalCtx` to start
 * @param {number}       durationS    Duration in seconds
 * @param {number}       peakGain     Peak amplitude (0–1)
 */
export function schedulePianoNote(externalCtx, freq, startAt, durationS, peakGain) {
  const ctx = getOrCreateContext();
  const time = translateTime(startAt, externalCtx);
  const safeDuration = Math.max(0.02, Number(durationS) || 0.2);
  const safeGain = Math.max(NEAR_ZERO, Number(peakGain) || 0.1);

  if (_piano && typeof _piano.start === 'function') {
    const midi = freqToMidi(freq);
    let stopFn = () => {};
    const tracked = () => {
      stopFn();
      _activeStops.delete(tracked);
    };
    // Drop the handle once the note finishes so long or looping playback
    // doesn't accumulate one per note ever played.
    const handle = _piano.start({
      note: midi,
      velocity: gainToVelocity(safeGain),
      time,
      duration: safeDuration,
      onEnded: () => _activeStops.delete(tracked),
    });
    stopFn = toStopFunction(handle);
    _activeStops.add(tracked);
    return tracked;
  }

  return scheduleFallbackTone(ctx, freq, time, safeDuration, safeGain);
}

/**
 * Schedules a microtonal sample note at a future time expressed relative to `externalCtx`.
 * Uses nearest MIDI note plus per-note detune cents when sample playback is available.
 */
export function scheduleMicrotonalPianoNote(externalCtx, freq, startAt, durationS, peakGain) {
  const ctx = getOrCreateContext();
  const time = translateTime(startAt, externalCtx);
  const safeDuration = Math.max(0.02, Number(durationS) || 0.2);
  const safeGain = Math.max(NEAR_ZERO, Number(peakGain) || 0.1);

  if (_piano && typeof _piano.start === 'function') {
    const { midi, detuneCents } = freqToMidiWithDetune(freq);
    const handle = _piano.start({
      note: midi,
      detune: detuneCents,
      velocity: gainToVelocity(safeGain),
      time,
      duration: safeDuration,
    });
    const stopFn = toStopFunction(handle);
    const tracked = () => {
      stopFn();
      _activeStops.delete(tracked);
    };
    _activeStops.add(tracked);
    return tracked;
  }

  return scheduleFallbackTone(ctx, freq, time, safeDuration, safeGain);
}

/**
 * Schedules an exact-frequency reference tone (never MIDI-quantized).
 * Useful for A/B pitch comparisons where cents differences must be audible.
 */
export function scheduleReferenceTone(externalCtx, freq, startAt, durationS, peakGain) {
  const ctx = getOrCreateContext();
  const time = translateTime(startAt, externalCtx);
  const safeDuration = Math.max(0.02, Number(durationS) || 0.2);
  const safeGain = Math.max(NEAR_ZERO, Number(peakGain) || 0.1);
  return scheduleFallbackTone(ctx, freq, time, safeDuration, safeGain);
}

/**
 * Schedules a short synthesized metronome click at a future time.
 *
 * @param {AudioContext} externalCtx  Caller's reference context (used only for time translation)
 * @param {number}       startAt      Absolute time in `externalCtx` to start
 * @param {number}       peakGain     Peak amplitude (0-1)
 */
export function scheduleMetronomeClick(externalCtx, startAt, peakGain = METRONOME_BASE_CLICK_GAIN) {
  const ctx = getOrCreateContext();
  const time = translateTime(startAt, externalCtx);
  const safeGain = Math.max(NEAR_ZERO, Number(peakGain) || METRONOME_BASE_CLICK_GAIN);
  return scheduleClickBurst(ctx, time, safeGain);
}

/**
 * Plays a piano note immediately using the shared context.
 * Returns milliseconds until the note finishes (for setTimeout chaining).
 *
 * @param {number} midi       MIDI note number
 * @param {number} durationS  Duration in seconds (default 1.2)
 * @param {number} peakGain   Peak amplitude (default 0.18)
 * @returns {number} Delay in ms
 */
const DEFAULT_PIANO_NOTE_GAIN = 0.18 * MASTER_VOLUME;

export function playPianoNoteNow(midi, durationS = 1.2, peakGain = DEFAULT_PIANO_NOTE_GAIN) {
  const ctx = getOrCreateContext();
  const time = ctx.currentTime + NOTE_START_OFFSET_S;
  if (_piano && typeof _piano.start === 'function') {
    _piano.start({ note: midi, velocity: gainToVelocity(peakGain), time, duration: durationS });
  } else {
    scheduleFallbackTone(ctx, midiToFrequencyHz(midi), time, durationS, peakGain);
  }
  return durationS * 1000 + 200;
}

/**
 * Starts a sustained held note (attack → decay → sustain until released).
 * Returns an object with a `stop()` method; pass it to `stopHeldTone()`.
 *
 * @param {number} freq      Frequency in Hz
 * @param {number} peakGain  Peak amplitude
 * @returns {{ stop: Function }}
 */
export function startHeldPianoTone(freq, peakGain) {
  const ctx = getOrCreateContext();

  if (_piano && typeof _piano.start === 'function') {
    const midi = freqToMidi(freq);
    const handle = _piano.start({ note: midi, velocity: gainToVelocity(peakGain) });
    return { stop: toStopFunction(handle) };
  }

  const stopFallback = startFallbackHeldTone(ctx, freq, peakGain);
  return { stop: stopFallback };
}

/**
 * Starts a sustained held note with microtonal detune support when sample playback is available.
 */
export function startHeldMicrotonalPianoTone(freq, peakGain) {
  const ctx = getOrCreateContext();

  if (_piano && typeof _piano.start === 'function') {
    const { midi, detuneCents } = freqToMidiWithDetune(freq);
    const handle = _piano.start({
      note: midi,
      detune: detuneCents,
      velocity: gainToVelocity(peakGain),
    });
    return { stop: toStopFunction(handle) };
  }

  const stopFallback = startFallbackHeldTone(ctx, freq, peakGain);
  return { stop: stopFallback };
}

/**
 * Releases a held tone returned by `startHeldPianoTone()`.
 * @param {{ stop: Function } | null} held
 */
export function stopHeldTone(held) {
  if (!held) return;
  try { held.stop(); } catch { /* ignore */ }
}

/** Plays a short "bing" success sound. */
export function playBing() {
  const ctx = getOrCreateContext();
  const now = ctx.currentTime + NOTE_START_OFFSET_S;
  const masterGain = ctx.createGain();
  masterGain.gain.setValueAtTime(NEAR_ZERO, now);
  masterGain.gain.linearRampToValueAtTime(0.22, now + 0.015);
  masterGain.gain.exponentialRampToValueAtTime(NEAR_ZERO, now + BING_DURATION_S);
  masterGain.connect(ctx.destination);
  [1, 2].forEach((mult) => {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(BING_FREQ_HZ * mult, now);
    osc.frequency.exponentialRampToValueAtTime(BING_FREQ_HZ * mult * 1.004, now + 0.04);
    const hg = ctx.createGain();
    hg.gain.value = mult === 1 ? 0.7 : 0.3;
    osc.connect(hg);
    hg.connect(masterGain);
    osc.start(now);
    osc.stop(now + BING_DURATION_S + 0.05);
  });
}

/** Plays a single low sawtooth buzz — the neutral/flat failure sound. */
function playLowBuzz() {
  const ctx = getOrCreateContext();
  const now = ctx.currentTime + NOTE_START_OFFSET_S;
  const masterGain = ctx.createGain();
  masterGain.gain.setValueAtTime(0.18, now);
  masterGain.gain.exponentialRampToValueAtTime(NEAR_ZERO, now + BUZZ_DURATION_S);
  masterGain.connect(ctx.destination);
  const osc = ctx.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.value = BUZZ_FREQ_HZ;
  osc.connect(masterGain);
  osc.start(now);
  osc.stop(now + BUZZ_DURATION_S + 0.05);
}

/** Plays two short high-pitched square-wave beeps — the sharp failure sound. */
function playHighBeeps() {
  const ctx = getOrCreateContext();
  const start = ctx.currentTime + NOTE_START_OFFSET_S;
  [0, 1].forEach((i) => {
    const beepStart = start + i * (SHARP_BEEP_DURATION_S + SHARP_BEEP_GAP_S);
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.16, beepStart);
    masterGain.gain.exponentialRampToValueAtTime(NEAR_ZERO, beepStart + SHARP_BEEP_DURATION_S);
    masterGain.connect(ctx.destination);
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.value = SHARP_BEEP_FREQ_HZ;
    osc.connect(masterGain);
    osc.start(beepStart);
    osc.stop(beepStart + SHARP_BEEP_DURATION_S + 0.05);
  });
}

/**
 * Plays a failure sound. When `direction` is 'flat' (sung too low) a single
 * low buzz plays; when 'sharp' (sung too high) two short high beeps play
 * instead, so the miss direction is audible without looking at the screen.
 */
export function playBuzz(direction = null) {
  if (direction === 'sharp') {
    playHighBeeps();
  } else {
    playLowBuzz();
  }
}

/**
 * Schedules a tonic cadence (I–IV–V–IV) using the provided AudioContext.
 * Returns the time after the cadence ends.
 */
export function scheduleCadence(externalCtx, startAt, beatSeconds, tonicMidi, chordGain) {
  let at = startAt;
  CADENCE_CHORD_OFFSETS.forEach((offset) => {
    const chordRoot = tonicMidi + offset;
    TRIAD_INTERVALS.forEach((triadOffset) => {
      const frequency = midiToFrequencyHz(chordRoot + triadOffset);
      schedulePianoNote(externalCtx, frequency, at, beatSeconds, chordGain);
    });
    at += beatSeconds;
  });
  return at;
}

function scheduleFallbackTone(ctx, freq, time, durationS, peakGain) {
  const osc = ctx.createOscillator();
  const gainNode = ctx.createGain();
  let cleanedUp = false;

  osc.type = 'triangle';
  osc.frequency.setValueAtTime(Math.max(20, Number(freq) || 440), time);

  gainNode.gain.setValueAtTime(NEAR_ZERO, time);
  gainNode.gain.linearRampToValueAtTime(Math.max(NEAR_ZERO, peakGain * 0.6), time + 0.01);
  gainNode.gain.exponentialRampToValueAtTime(NEAR_ZERO, time + Math.max(0.03, durationS));

  osc.connect(gainNode);
  gainNode.connect(ctx.destination);
  osc.start(time);
  osc.stop(time + Math.max(0.03, durationS) + 0.03);

  const tracked = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      gainNode.gain.cancelScheduledValues(ctx.currentTime);
      gainNode.gain.setValueAtTime(NEAR_ZERO, ctx.currentTime);
      osc.stop();
    } catch {
      // ignore stop race
    } finally {
      _activeStops.delete(tracked);
    }
  };

  _activeStops.add(tracked);
  osc.onended = () => {
    _activeStops.delete(tracked);
    osc.onended = null;
  };

  return tracked;
}

function scheduleClickBurst(ctx, time, peakGain) {
  const source = ctx.createBufferSource();
  source.buffer = getOrCreateClickBuffer(ctx);

  const filter = ctx.createBiquadFilter();
  filter.type = 'highpass';
  filter.frequency.setValueAtTime(2400, time);
  filter.Q.setValueAtTime(1.1, time);

  const gainNode = ctx.createGain();
  gainNode.gain.setValueAtTime(NEAR_ZERO, time);
  gainNode.gain.linearRampToValueAtTime(Math.max(NEAR_ZERO, peakGain), time + 0.001);
  gainNode.gain.exponentialRampToValueAtTime(NEAR_ZERO, time + CLICK_DURATION_S);

  source.connect(filter);
  filter.connect(gainNode);
  gainNode.connect(ctx.destination);

  source.start(time);
  source.stop(time + CLICK_DURATION_S + 0.01);

  const tracked = () => {
    try {
      gainNode.gain.cancelScheduledValues(ctx.currentTime);
      gainNode.gain.setValueAtTime(NEAR_ZERO, ctx.currentTime);
      source.stop();
    } catch {
      // ignore stop race
    } finally {
      _activeStops.delete(tracked);
    }
  };

  _activeStops.add(tracked);
  source.onended = () => {
    _activeStops.delete(tracked);
    source.onended = null;
  };

  return tracked;
}

function getOrCreateClickBuffer(ctx) {
  if (_clickBuffer && _clickBuffer.sampleRate === ctx.sampleRate) {
    return _clickBuffer;
  }

  const frameCount = Math.max(1, Math.floor(ctx.sampleRate * CLICK_DURATION_S));
  const buffer = ctx.createBuffer(1, frameCount, ctx.sampleRate);
  const channel = buffer.getChannelData(0);
  for (let index = 0; index < frameCount; index += 1) {
    const decay = 1 - index / frameCount;
    channel[index] = (Math.random() * 2 - 1) * decay;
  }
  _clickBuffer = buffer;
  return buffer;
}

function startFallbackHeldTone(ctx, freq, peakGain) {
  const now = ctx.currentTime + NOTE_START_OFFSET_S;
  const osc = ctx.createOscillator();
  const gainNode = ctx.createGain();

  osc.type = 'triangle';
  osc.frequency.setValueAtTime(Math.max(20, Number(freq) || 440), now);

  gainNode.gain.setValueAtTime(NEAR_ZERO, now);
  gainNode.gain.linearRampToValueAtTime(Math.max(NEAR_ZERO, (Number(peakGain) || 0.12) * 0.6), now + 0.02);

  osc.connect(gainNode);
  gainNode.connect(ctx.destination);
  osc.start(now);

  return () => {
    try {
      const stopAt = ctx.currentTime;
      gainNode.gain.cancelScheduledValues(stopAt);
      gainNode.gain.setValueAtTime(Math.max(NEAR_ZERO, gainNode.gain.value || NEAR_ZERO), stopAt);
      gainNode.gain.exponentialRampToValueAtTime(NEAR_ZERO, stopAt + 0.04);
      osc.stop(stopAt + 0.06);
    } catch {
      // ignore stop race
    }
  };
}

function toStopFunction(handle) {
  if (typeof handle === 'function') {
    return handle;
  }
  if (handle && typeof handle.stop === 'function') {
    return () => {
      try {
        handle.stop();
      } catch {
        // ignore stop race
      }
    };
  }
  return () => undefined;
}