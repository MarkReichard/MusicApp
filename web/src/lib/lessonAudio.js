/**
 * Shared audio helpers for pages that play a lesson's melody and chords from
 * a buildSingTimeline() timeline.
 *
 * Events are plain {atSec, midi, durSec, gain} data. startAudioPump() hands
 * them to Web Audio a few seconds at a time, so even a whole song never has
 * thousands of pending notes sitting in the audio graph.
 */

import { buildBeatEvents, NOTE_DURATION_RATIO } from './useChordPlayer';
import { midiToFrequencyHz } from './musicTheory';
import { schedulePianoNote } from './pianoSynth';

export const AUDIO_LOOKAHEAD_SEC = 3;
const AUDIO_PUMP_INTERVAL_MS = 250;

/**
 * One event per sung/played note bar. `notes` must be the array the timeline
 * was built from, since bar.index points into it.
 */
export function melodyEvents(expectedBars, notes, gain) {
  return expectedBars
    .filter((bar) => Number.isFinite(notes[bar.index]?.midi))
    .map((bar) => ({
      atSec: bar.startSec,
      midi: notes[bar.index].midi,
      durSec: bar.noteEndSec - bar.startSec,
      gain,
    }));
}

/**
 * Boom-chuck chord events on the same beat grid as the timeline: beat N of the
 * lesson sounds at startSec + N * beatSeconds.
 */
export function chordEvents(measures, midiShift, beatSeconds, startSec) {
  const events = [];
  for (const beat of buildBeatEvents(measures, midiShift)) {
    const atSec = startSec + beat.beatIndex * beatSeconds;
    const durSec = beat.durationS ?? beatSeconds * NOTE_DURATION_RATIO;
    beat.midiNotes.forEach((midi) => events.push({ atSec, midi, durSec, gain: beat.gain }));
  }
  return events;
}

/**
 * Every 250 ms, asks takeDue(horizonSec) for events that should sound before
 * `horizonSec` (AudioContext time, with atSec already absolute) and schedules
 * them. Returns a function that stops the pump; notes already handed to Web
 * Audio are reported through onScheduled(stopNote) so callers can silence them.
 */
export function startAudioPump(context, takeDue, onScheduled) {
  const pump = () => {
    for (const event of takeDue(context.currentTime + AUDIO_LOOKAHEAD_SEC)) {
      const stopNote = schedulePianoNote(context, midiToFrequencyHz(event.midi), event.atSec, event.durSec, event.gain);
      if (typeof stopNote === 'function') {
        onScheduled?.(stopNote);
      }
    }
  };
  pump();
  const intervalId = globalThis.setInterval(pump, AUDIO_PUMP_INTERVAL_MS);
  return () => globalThis.clearInterval(intervalId);
}
