import { INSTRUMENT_OPTIONS } from './pianoSynth';

const STORAGE_KEY = 'musicapp.web.pitchMatch.v1';

const DEFAULTS = {
  selectedKey:    'C',
  noteCount:      5,
  toleranceCents: 50,
  toneDurationS:  1.2,
  singDelayS:     0,
  selectedInstrument: 'acoustic_grand_piano',
  enforceDelayViolation: true,
  spacedRepetitionEnabled: true,
  retryMissedUntilCorrect: false,
  octaveOffset: 0,
};

const VALID_INSTRUMENTS = new Set(INSTRUMENT_OPTIONS.map((option) => option.value));
const VALID_OCTAVE_OFFSETS = new Set([-2, -1, 0, 1, 2]);

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function loadPitchMatchSettings() {
  const stored = load();

  const noteCount = Number(stored.noteCount);
  const toleranceCents = Number(stored.toleranceCents);
  const toneDurationS = Number(stored.toneDurationS);
  const singDelayS = Number(stored.singDelayS);

  return {
    selectedKey: typeof stored.selectedKey === 'string' && stored.selectedKey
      ? stored.selectedKey
      : DEFAULTS.selectedKey,
    selectedInstrument: typeof stored.selectedInstrument === 'string' && VALID_INSTRUMENTS.has(stored.selectedInstrument)
      ? stored.selectedInstrument
      : DEFAULTS.selectedInstrument,
    noteCount: Number.isFinite(noteCount) && noteCount >= 1
      ? Math.round(noteCount)
      : DEFAULTS.noteCount,
    toleranceCents: Number.isFinite(toleranceCents)
      ? Math.max(0, Math.min(50, Math.round(toleranceCents)))
      : DEFAULTS.toleranceCents,
    toneDurationS: Number.isFinite(toneDurationS) && toneDurationS > 0
      ? toneDurationS
      : DEFAULTS.toneDurationS,
    singDelayS: Number.isFinite(singDelayS)
      ? Math.max(0, Math.min(10, singDelayS))
      : DEFAULTS.singDelayS,
    enforceDelayViolation: typeof stored.enforceDelayViolation === 'boolean'
      ? stored.enforceDelayViolation
      : DEFAULTS.enforceDelayViolation,
    spacedRepetitionEnabled: typeof stored.spacedRepetitionEnabled === 'boolean'
      ? stored.spacedRepetitionEnabled
      : DEFAULTS.spacedRepetitionEnabled,
    retryMissedUntilCorrect: typeof stored.retryMissedUntilCorrect === 'boolean'
      ? stored.retryMissedUntilCorrect
      : DEFAULTS.retryMissedUntilCorrect,
    octaveOffset: VALID_OCTAVE_OFFSETS.has(Number(stored.octaveOffset))
      ? Number(stored.octaveOffset)
      : DEFAULTS.octaveOffset,
  };
}

export function savePitchMatchSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore quota/private-mode errors
  }
}
