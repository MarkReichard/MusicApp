import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { getLessonById, lessons } from '../lib/lessons';
import { SingInputGraphV2 } from '../components/trainer/SingInputGraphV2';
import {
  buildSections,
  buildSingTimeline,
  computeTransposition,
  getLessonDefaults,
  isSongLesson,
  shiftNotes,
  transposeChordMeasures,
} from '../lib/lessonUtils';
import { anchorClocks, chordEvents, melodyEvents, startAudioPump } from '../lib/lessonAudio';
import { createPassScheduler, rolesForPass } from '../lib/jamPasses';
import { AUDIO_DELAY_RANGE_MS, getTrainerOptionsForLesson, loadAudioDelayMs, saveAudioDelayMs, saveTrainerOptionsSettings, trainerOptionsStorageKey } from '../lib/trainerOptionsSettings';
import { INSTRUMENT_OPTIONS, getPianoAudioContext, loadInstrument, scheduleMetronomeClick, stopAllNotes } from '../lib/pianoSynth';
import { TARGET_NOTE_GAIN, beatSecondsFromTempo, midiToFrequencyHz } from '../lib/musicTheory';

const USER_PLAYS_OPTIONS = [
  { value: 'melody', label: 'Melody' },
  { value: 'chords', label: 'Chords' },
  { value: 'alternate-chords-first', label: 'Alternate – chords first, then melody' },
  { value: 'alternate-melody-first', label: 'Alternate – melody first, then chords' },
];

const ROLE_LABELS = { melody: 'Melody', chords: 'Chords' };
const NO_HISTORY = [];
const FINISH_TAIL_SEC = 0.5;
const GRAPH_PITCH_PADDING_SEMITONES = 3;
const TICK_MS = 50;

export function JamPracticePage() {
  const { lessonId } = useParams();
  const songLessons = useMemo(() => lessons.filter(isSongLesson), []);
  const requested = getLessonById(lessonId);
  const lesson = isSongLesson(requested) ? requested : songLessons[0];

  if (!lesson) {
    return (
      <div className="card controls">
        <p>No song lessons found.</p>
        <Link className="button secondary home-icon-button" to="/lessons" title="Back to lessons" aria-label="Back to lessons">⌂</Link>
      </div>
    );
  }

  // Keyed so each tune starts with its own key and tempo.
  return <JamPractice key={lesson.id} lesson={lesson} songLessons={songLessons} />;
}

function JamPractice({ lesson, songLessons }) {
  const navigate = useNavigate();
  const { allowedKeys, tempoRange } = getLessonDefaults(lesson);

  // Remembered per tune, the same way the trainer and sing pages remember theirs.
  const optionsKey = useMemo(() => trainerOptionsStorageKey(lesson.id, 'jam'), [lesson.id]);
  const initialOptions = useMemo(() => getTrainerOptionsForLesson(lesson, optionsKey), [lesson, optionsKey]);
  const [selectedKey, setSelectedKey] = useState(initialOptions.selectedKey);
  const [tempoBpm, setTempoBpm] = useState(initialOptions.tempoBpm);
  const [repeat, setRepeat] = useState(initialOptions.repeat);
  const [userPlays, setUserPlays] = useState(
    USER_PLAYS_OPTIONS.some((option) => option.value === initialOptions.userPlays) ? initialOptions.userPlays : 'melody',
  );
  const [instrument, setInstrument] = useState(initialOptions.instrument);
  const [audioDelayMs, setAudioDelayMs] = useState(loadAudioDelayMs);
  useEffect(() => { saveAudioDelayMs(audioDelayMs); }, [audioDelayMs]);

  useEffect(() => {
    saveTrainerOptionsSettings({ selectedKey, tempoBpm, repeat, userPlays, instrument }, optionsKey);
  }, [optionsKey, selectedKey, tempoBpm, repeat, userPlays, instrument]);

  // Set only while playing: where the visible pass started on the wall clock.
  const [session, setSession] = useState(null);
  const [passIndex, setPassIndex] = useState(0);
  // Bumped on every stop so the graph remounts scrolled back to the start of the tune.
  const [graphResetCount, setGraphResetCount] = useState(0);

  // Read by the audio pump and tick timer, which outlive the render that created them.
  const repeatRef = useRef(repeat);
  const userPlaysRef = useRef(userPlays);
  repeatRef.current = repeat;
  userPlaysRef.current = userPlays;
  const runRef = useRef({ id: 0, tickId: null, stopPump: null, getLastPass: () => null, displayPass: -1 });

  const beatSeconds = beatSecondsFromTempo(tempoBpm);
  const countInBeats = lesson.timeSig?.beats ?? 4;
  const { keySemitoneShift, totalMidiShift } = computeTransposition(lesson, selectedKey, lesson.defaultOctave);

  const notes = useMemo(
    () => shiftNotes(buildSections(lesson, lesson.measures.length)[0]?.notes ?? [], totalMidiShift),
    [lesson, totalMidiShift],
  );
  // Fit the graph to this tune (in this key) so no note can fall off the top or bottom.
  const [graphMinHz, graphMaxHz] = useMemo(() => {
    const midis = notes.filter((n) => Number.isFinite(n.midi)).map((n) => n.midi);
    const low = midis.length ? Math.min(...midis) : 60;
    const high = midis.length ? Math.max(...midis) : 72;
    return [
      midiToFrequencyHz(low - GRAPH_PITCH_PADDING_SEMITONES),
      midiToFrequencyHz(high + GRAPH_PITCH_PADDING_SEMITONES),
    ];
  }, [notes]);
  const timeline = useMemo(
    () => buildSingTimeline({
      notes,
      tempoBpm,
      singOctave: lesson.defaultOctave,
      selectedKey,
      playTonicCadence: false,
      hearExerciseFirst: false,
      gracePeriodPercent: 100,
      countdownBeats: countInBeats,
    }),
    [notes, tempoBpm, lesson.defaultOctave, selectedKey, countInBeats],
  );
  const chordMeasures = useMemo(
    () => transposeChordMeasures(lesson.measures, keySemitoneShift),
    [lesson.measures, keySemitoneShift],
  );

  // Time (from the start of playback) at which the tune's first beat falls, after the count-in.
  const leadSec = timeline.singStartSec + beatSeconds * countInBeats;
  const passSec = lesson.measures.reduce((sum, measure) => sum + measure.beats, 0) * beatSeconds;

  const stopPlayback = useCallback(() => {
    const run = runRef.current;
    run.id += 1;
    globalThis.clearInterval(run.tickId);
    run.tickId = null;
    run.stopPump?.();
    run.stopPump = null;
    stopAllNotes();
    setSession(null);
    setPassIndex(0);
    setGraphResetCount((count) => count + 1);
  }, []);

  useEffect(() => () => stopPlayback(), [stopPlayback]);

  // Changing these mid-tune would leave the audio and the graph disagreeing.
  useEffect(() => {
    stopPlayback();
  }, [tempoBpm, selectedKey, stopPlayback]);

  useEffect(() => {
    void loadInstrument(instrument);
  }, [instrument]);

  async function handlePlay() {
    stopPlayback();
    const run = runRef.current;
    const runId = run.id;
    run.displayPass = -1;

    const context = getPianoAudioContext();
    // Anchor both clocks only after the context is running, so the graph and
    // the audio start from the same instant.
    await context.resume().catch(() => undefined);
    if (run.id !== runId) {
      return;
    }
    const { audioBaseSec, wallBaseMs } = anchorClocks(context, audioDelayMs);

    const melody = melodyEvents(timeline.expectedBars, notes, TARGET_NOTE_GAIN);
    const chords = chordEvents(lesson.measures, totalMidiShift, beatSeconds, leadSec);

    for (let beat = 0; beat < countInBeats; beat += 1) {
      scheduleMetronomeClick(context, audioBaseSec + leadSec - (countInBeats - beat) * beatSeconds);
    }

    const scheduler = createPassScheduler({
      melody,
      chords,
      passSec,
      audioBaseSec,
      getUserPlays: () => userPlaysRef.current,
      getRepeat: () => repeatRef.current,
    });
    run.getLastPass = scheduler.getLastPass;
    run.stopPump = startAudioPump(context, scheduler.takeDue);

    const showPass = (displayPass) => {
      run.displayPass = displayPass;
      setPassIndex(displayPass);
      setSession({ startMs: wallBaseMs + displayPass * passSec * 1000, stopScrollSec: leadSec + passSec });
    };
    showPass(0);

    run.tickId = globalThis.setInterval(() => {
      const elapsedSec = (performance.now() - wallBaseMs) / 1000;
      const timedPass = elapsedSec < leadSec ? 0 : Math.floor((elapsedSec - leadSec) / passSec);
      const lastPass = run.getLastPass();
      const shownPass = lastPass === null ? timedPass : Math.min(timedPass, lastPass);
      if (shownPass !== run.displayPass) {
        showPass(shownPass);
      }
      if (lastPass !== null && elapsedSec >= leadSec + (lastPass + 1) * passSec + FINISH_TAIL_SEC) {
        stopPlayback();
      }
    }, TICK_MS);
  }

  const isPlaying = session !== null;
  const roles = rolesForPass(userPlays, passIndex);
  const isAlternating = userPlays.startsWith('alternate');

  return (
    <div className="trainer-grid">
      <div className="card controls">
        <div className="lesson-title-row sing-title-row">
          <h3>{lesson.name} · Jam</h3>
          <span className="sing-title-spacer" />
          <small>{`${lesson.measures.length} measures · Key ${selectedKey}`}</small>
        </div>

        <div className="jam-options" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10 }}>
          <label className="jam-field" style={fieldStyle}>
            <span>Tune</span>
            <select value={lesson.id} onChange={(event) => navigate(`/jam/${event.target.value}`)}>
              {songLessons.map((song) => (
                <option key={song.id} value={song.id}>{song.name}</option>
              ))}
            </select>
          </label>

          <label className="jam-field" style={fieldStyle}>
            <span>User plays:</span>
            <select value={userPlays} onChange={(event) => setUserPlays(event.target.value)}>
              {USER_PLAYS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>

          <label className="jam-field" style={fieldStyle}>
            <span>Key</span>
            <select value={selectedKey} onChange={(event) => setSelectedKey(event.target.value)}>
              {allowedKeys.map((key) => (
                <option key={key} value={key}>{key}</option>
              ))}
            </select>
          </label>

          <label className="jam-field" style={fieldStyle}>
            <span>Tempo {tempoBpm} BPM</span>
            <input
              type="range"
              min={tempoRange.min}
              max={tempoRange.max}
              value={tempoBpm}
              onChange={(event) => setTempoBpm(Number(event.target.value))}
            />
          </label>

          <label
            className="jam-field"
            style={fieldStyle}
            title="If the graph is out of step with what you hear (common on Bluetooth), raise this until the bars reach the playhead as you hear each note."
          >
            <span>Audio delay {audioDelayMs} ms</span>
            <input
              type="range"
              min={AUDIO_DELAY_RANGE_MS.min}
              max={AUDIO_DELAY_RANGE_MS.max}
              step="10"
              value={audioDelayMs}
              onChange={(event) => setAudioDelayMs(Number(event.target.value))}
            />
          </label>

          <label className="jam-field" style={fieldStyle}>
            <span>Instrument</span>
            <select value={instrument} onChange={(event) => setInstrument(event.target.value)}>
              {INSTRUMENT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 13 }}>
            <input type="checkbox" checked={repeat} onChange={(event) => setRepeat(event.target.checked)} />
            {' '}Repeat
          </label>
          {isPlaying ? (
            <button type="button" className="button" onClick={stopPlayback} title="Stop" aria-label="Stop">■ Stop</button>
          ) : (
            <button type="button" className="button" onClick={() => void handlePlay()} title="Play" aria-label="Play">▶ Play</button>
          )}
          <Link className="button secondary home-icon-button" to="/lessons" title="Back to lessons" aria-label="Back to lessons">⌂</Link>
        </div>

        {isAlternating && !repeat ? (
          <small style={{ color: '#64748b' }}>Alternating swaps parts on each pass. Check Repeat to hear the second pass.</small>
        ) : null}
      </div>

      <div className="card controls trainer-input-panel">
        <div className="input-header">
          <h3>Jam</h3>
          <div className="input-progress">
            <span className="progress-text">
              {isPlaying
                ? `Pass ${passIndex + 1} · You: ${ROLE_LABELS[roles.user]} · App: ${ROLE_LABELS[roles.app]}`
                : `You: ${ROLE_LABELS[rolesForPass(userPlays, 0).user]} · App: ${ROLE_LABELS[rolesForPass(userPlays, 0).app]}`}
            </span>
          </div>
        </div>

        <SingInputGraphV2
          key={`${lesson.id}-${selectedKey}-${tempoBpm}-${graphResetCount}`}
          minFrequencyHz={graphMinHz}
          maxFrequencyHz={graphMaxHz}
          history={NO_HISTORY}
          sessionStartMs={session?.startMs}
          stopScrollSec={session?.stopScrollSec}
          expectedBars={timeline.expectedBars}
          chordMeasures={chordMeasures}
          chordStartSec={leadSec}
          chordBeatSec={beatSeconds}
        />
      </div>
    </div>
  );
}

const fieldStyle = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 };
