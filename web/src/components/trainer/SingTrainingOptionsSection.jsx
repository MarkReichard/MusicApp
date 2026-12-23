import React from 'react';
import { Link } from 'react-router-dom';
import { INSTRUMENT_OPTIONS } from '../../lib/pianoSynth';
import { AUDIO_DELAY_RANGE_MS } from '../../lib/trainerOptionsSettings';

export function SingTrainingOptionsSection({
  optionsOpen,
  onToggleOptions,
  allowedKeys,
  selectedKey,
  onSelectedKeyChange,
  tempoRange,
  tempoBpm,
  onTempoBpmChange,
  allowedOctaves,
  singOctave,
  onSingOctaveChange,
  playTonicCadence,
  onPlayTonicCadenceChange,
  hearExerciseFirst,
  onHearExerciseFirstChange,
  karaokeLabelMode,
  onKaraokeLabelModeChange,
  instrument,
  onInstrumentChange,
  rangeSuggestionText,
  onApplyRangeDefaults,
  disableApplyRangeDefaults,
  toleranceCents,
  onToleranceCentsChange,
  gracePeriodPercent,
  onGracePeriodPercentChange,
  promptOctaveShift,
  onPromptOctaveShiftChange,
  validPromptOctaveShifts,
  audioDelayMs,
  onAudioDelayMsChange,
}) {
  return (
    <>
      <div className="trainer-controls-row">
        <button
          className="accordion-toggle trainer-options-toggle"
          onClick={onToggleOptions}
          type="button"
          title={optionsOpen ? 'Hide sing training options' : 'Show sing training options'}
          aria-label={optionsOpen ? 'Hide sing training options' : 'Show sing training options'}
        >
          <span>Sing Training Options</span>
          <span>{optionsOpen ? '▾' : '▸'}</span>
        </button>
      </div>

      {optionsOpen ? (
        <div className="options-accordion card">
          <div className="accordion-content">
            <div className="row">
              <span>Key</span>
              <select value={selectedKey} onChange={(event) => onSelectedKeyChange(event.target.value)}>
                {allowedKeys.map((key) => (
                  <option key={key} value={key}>{key}</option>
                ))}
              </select>
            </div>

            <div className="row">
              <span>Tempo {tempoBpm} BPM</span>
              <input
                type="range"
                min={tempoRange.min}
                max={tempoRange.max}
                value={tempoBpm}
                onChange={(event) => onTempoBpmChange(Number(event.target.value))}
              />
            </div>

            <div className="row">
              <span>Singing octave</span>
              <select value={singOctave} onChange={(event) => onSingOctaveChange(Number(event.target.value))}>
                {allowedOctaves.map((octave) => (
                  <option key={octave} value={octave}>Oct {octave}</option>
                ))}
              </select>
            </div>

            <div className="row">
              <span>Prompt octave</span>
              <select
                value={promptOctaveShift}
                onChange={(event) => onPromptOctaveShiftChange(Number(event.target.value))}
              >
                {[-2, -1, 0, 1, 2].map((shift) => (
                  <option
                    key={shift}
                    value={shift}
                    disabled={!validPromptOctaveShifts?.includes(shift)}
                  >
                    {shift === 0 ? 'Normal' : shift > 0 ? `+${shift} octave` : `${shift} octave`}
                  </option>
                ))}
              </select>
            </div>

            <div className="row">
              <span>Instrument</span>
              <select value={instrument} onChange={(event) => onInstrumentChange(event.target.value)}>
                {INSTRUMENT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>

            <div className="row" title="If the graph is out of step with what you hear (common on Bluetooth), raise this until the bars reach the playhead as you hear each note.">
              <span>Audio delay {audioDelayMs} ms</span>
              <input
                type="range"
                min={AUDIO_DELAY_RANGE_MS.min}
                max={AUDIO_DELAY_RANGE_MS.max}
                step="10"
                value={audioDelayMs}
                onChange={(event) => onAudioDelayMsChange(Number(event.target.value))}
              />
            </div>

            <div className="row">
              <span>Play I-IV-V-IV first</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <input
                    type="radio"
                    name="play-tonic-cadence"
                    checked={playTonicCadence}
                    onChange={() => onPlayTonicCadenceChange(true)}
                  />
                  {' '}
                  Yes
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <input
                    type="radio"
                    name="play-tonic-cadence"
                    checked={!playTonicCadence}
                    onChange={() => onPlayTonicCadenceChange(false)}
                  />
                  {' '}
                  No
                </label>
              </div>
            </div>

            <div className="row">
              <span>Hear exercise first</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <input
                    type="radio"
                    name="hear-exercise-first"
                    checked={hearExerciseFirst}
                    onChange={() => onHearExerciseFirstChange(true)}
                  />
                  {' '}
                  Yes
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <input
                    type="radio"
                    name="hear-exercise-first"
                    checked={!hearExerciseFirst}
                    onChange={() => onHearExerciseFirstChange(false)}
                  />
                  {' '}
                  No
                </label>
              </div>
            </div>

            <div className="row">
              <span>Karaoke labels</span>
              <select value={karaokeLabelMode} onChange={(event) => onKaraokeLabelModeChange(event.target.value)}>
                <option value="lyrics">Lyrics</option>
                <option value="solfege">Solfege</option>
              </select>
            </div>

            <div className="row">
              <span>Range defaults</span>
              <button
                type="button"
                className="button secondary"
                onClick={onApplyRangeDefaults}
                disabled={disableApplyRangeDefaults}
                title="Apply recommended key and octave from saved pitch range"
                aria-label="Apply recommended key and octave from saved pitch range"
              >
                Use My Range
              </button>
            </div>

            {rangeSuggestionText ? <small>{rangeSuggestionText}</small> : null}

            <div className="row">
              <span>Tolerance (cents)</span>
              <input
                type="number"
                min="0"
                max="50"
                step="1"
                value={toleranceCents}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  if (!Number.isFinite(next)) {
                    return;
                  }
                  onToleranceCentsChange(Math.max(0, Math.min(50, Math.round(next))));
                }}
              />
            </div>

            <div className="row">
              <span>Scored window (%)</span>
              <input
                type="number"
                min="50"
                max="100"
                step="1"
                value={gracePeriodPercent}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  if (!Number.isFinite(next)) {
                    return;
                  }
                  onGracePeriodPercentChange(Math.max(50, Math.min(100, Math.round(next))));
                }}
              />
            </div>

            <div className="row">
              <span>Mic settings</span>
              <Link
                className="button secondary"
                to="/pitch-lab"
                title="Open mic settings"
                aria-label="Open mic settings"
              >
                Open Mic Settings
              </Link>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
