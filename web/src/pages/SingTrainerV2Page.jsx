import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { getLessonById } from '../lib/lessons';
import { loadPitchSettings } from '../lib/pitchSettings';
import { loadPitchRangeSettings } from '../lib/pitchRangeSettings';
import { recommendKeyAndOctaveForRange } from '../lib/pitchRangeRecommendation';
import { getTrainerOptionsForLesson, hasStoredTrainerOptions, saveTrainerOptionsSettings, trainerOptionsStorageKey } from '../lib/trainerOptionsSettings';
import { useStablePitchTracker } from '../lib/useStablePitchTracker';
import { SingInputGraphV2 } from '../components/trainer/SingInputGraphV2';
import { KaraokeOverlay } from '../components/trainer/KaraokeOverlay';
import { SingTrainingOptionsSection } from '../components/trainer/SingTrainingOptionsSection';
import { DetectorLogDebugControls } from '../components/trainer/DetectorLogDebugControls';
import { buildBeatEvents, NOTE_DURATION_RATIO } from '../lib/useChordPlayer';
import {
  tonicMidiFromKeyOctave,
  midiToFrequencyHz,
  midiToNoteLabel,
  SEMITONES_PER_OCTAVE,
  CADENCE_CHORD_OFFSETS,
  TRIAD_INTERVALS,
  beatSecondsFromTempo,
  NOTE_DURATION_SCALE,
  AUDIO_START_OFFSET_SECONDS,
  NOTE_GAP_SECONDS,
  PLAYBACK_BUFFER_MS,
  CADENCE_CHORD_GAIN,
  TARGET_NOTE_GAIN,
  MASTER_VOLUME,
  SING_COUNTDOWN_BEATS,
  solfegeForChromaticOffset,
  nearestMidiByOctave,
} from '../lib/musicTheory';
import { buildSections, buildSingTimeline, evaluateBarMatch, applyBarEvaluation, getLessonDefaults, computeTransposition, transposeChordMeasures, shiftNotes, getRangeSuggestionText, isSongLesson } from '../lib/lessonUtils';
import { schedulePianoNote, loadInstrument, getPianoAudioContext } from '../lib/pianoSynth';

const SING_GUIDE_NOTE_GAIN = 0.08 * MASTER_VOLUME;
const AUDIO_LOOKAHEAD_SEC = 3;
const AUDIO_PUMP_INTERVAL_MS = 250;

export function SingTrainerV2Page() {
  const { lessonId } = useParams();
  const [searchParams] = useSearchParams();
  const lesson = useMemo(() => getLessonById(lessonId), [lessonId]);
  const isSong = isSongLesson(lesson);
  const optionsKey = useMemo(() => trainerOptionsStorageKey(lesson?.id, 'sing'), [lesson]);
  const pitchSettings = useMemo(() => loadPitchSettings(), []);
  const savedPitchRange = useMemo(() => loadPitchRangeSettings(), []);
  const hasSavedPitchRange = Number.isFinite(savedPitchRange.minMidi) && Number.isFinite(savedPitchRange.maxMidi);
  const rangeRecommendation = useMemo(
    () => recommendKeyAndOctaveForRange({
      lesson,
      userMinMidi: savedPitchRange.minMidi,
      userMaxMidi: savedPitchRange.maxMidi,
    }),
    [lesson, savedPitchRange.maxMidi, savedPitchRange.minMidi],
  );
  const initialOptions = useMemo(
    () => getTrainerOptionsForLesson(lesson, optionsKey, rangeRecommendation),
    [lesson, optionsKey, rangeRecommendation],
  );
  const [selectedKey, setSelectedKey] = useState(initialOptions.selectedKey);
  const [tempoBpm, setTempoBpm] = useState(initialOptions.tempoBpm);
  const [playTonicCadence, setPlayTonicCadence] = useState(initialOptions.playTonicCadence);
  const [hearExerciseFirst, setHearExerciseFirst] = useState(initialOptions.hearExerciseFirst);
  const [karaokeLabelMode, setKaraokeLabelMode] = useState(initialOptions.karaokeLabelMode ?? 'lyrics');
  const [singOctave, setSingOctave] = useState(initialOptions.singOctave);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [sectionIndex, setSectionIndex] = useState(0);
  const [index, setIndex] = useState(0);
  const [correctIndices, setCorrectIndices] = useState([]);
  const [isPlayingTarget, setIsPlayingTarget] = useState(false);
  const [toleranceCents, setToleranceCents] = useState(initialOptions.toleranceCents);
  const [gracePeriodPercent, setGracePeriodPercent] = useState(initialOptions.gracePeriodPercent);
  const [instrument, setInstrument] = useState(initialOptions.instrument);
  const [promptOctaveShift, setPromptOctaveShift] = useState(initialOptions.promptOctaveShift ?? 0);

  // Save range-based defaults on first visit so they persist
  useEffect(() => {
    if (!hasStoredTrainerOptions(optionsKey) && rangeRecommendation) {
      saveTrainerOptionsSettings(
        { selectedKey: initialOptions.selectedKey, singOctave: initialOptions.singOctave },
        optionsKey,
      );
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [measureWindowSize, setMeasureWindowSize] = useState(4);
  const [singWholeSong, setSingWholeSong] = useState(false);
  const totalMeasureCount = lesson?.measures?.length ?? 0;
  // Sections sliced at the user-chosen page size, used only to decide whether
  // paging controls (prev/next, measure stepper) are relevant for this lesson.
  const pagedSections = useMemo(() => buildSections(lesson, measureWindowSize), [lesson, measureWindowSize]);
  const canPageSections = pagedSections.length > 1;
  // When "sing whole song" is on, treat the entire lesson as a single section
  // (equivalent to setting the measure count to the total measure count) so the
  // exercise plays through without interrupting to page to the next section.
  const effectiveWindowSize = singWholeSong && totalMeasureCount > 0 ? totalMeasureCount : measureWindowSize;
  const sections = useMemo(() => buildSections(lesson, effectiveWindowSize), [lesson, effectiveWindowSize]);
  const sectionMeasures = sections[sectionIndex]?.measures ?? null;
  const [chordModeEnabled, setChordModeEnabled] = useState(true);
  const [melodyEnabled, setMelodyEnabled] = useState(true);
  // Mirrors sectionIndex but updates synchronously, so async playback callbacks
  // (which keep calling functions captured at an earlier render) always read the
  // true current section instead of a value frozen at that render.
  const sectionIndexRef = useRef(0);
  const [session, setSession] = useState(null);
  const [barResults, setBarResults] = useState({});
  const [barMissReasons, setBarMissReasons] = useState({});
  const evaluatedBarsRef = useRef(new Set());
  const historyRef = useRef([]);
  const playbackRef = useRef({
    runId: 0,
    timeoutId: null,
    pumpId: null,
    resolveWait: null,
    noteStops: [],
  });

  const {
    current,
    history,
    clearTrackingData,
    detectorLogSummary,
    clearDetectorLog,
    getDetectorLogRows,
  } = useStablePitchTracker({ enabled: true, maxHistoryPoints: 12000, pitchSettings });
  const isDebug = searchParams.get('debug') === 'true';

  const { allowedKeys, tempoRange, allowedOctaves } = getLessonDefaults(lesson);
  const { keySemitoneShift, totalMidiShift } = computeTransposition(lesson, selectedKey, singOctave);
  const promptMidiShift = promptOctaveShift * 12;
  const activeSection = sections[sectionIndex] ?? sections[0];
  const activeEvents = activeSection?.notes ?? [];
  const activeNotes = activeEvents.filter((note) => note?.type !== 'rest' && Number.isFinite(note?.midi));

  // Determine which prompt octave shift options keep all notes within MIDI 0–127.
  const validPromptOctaveShifts = useMemo(() => {
    const candidates = [-2, -1, 0, 1, 2];
    return candidates.filter((shift) => {
      const extraSemitones = shift * 12;
      return activeNotes.every((note) => {
        const shifted = note.midi + totalMidiShift + extraSemitones;
        return shifted >= 0 && shifted <= 127;
      });
    });
  }, [activeNotes, totalMidiShift]);
  // Each pitch sample only needs adjusting once, when it first shows up, so
  // results are cached per sample instead of rebuilding the whole history
  // every time a new sample arrives.
  const scoringCacheRef = useRef({ session: null, entries: new WeakMap() });
  const scoringHistory = useMemo(() => {
    if (!session?.expectedBars?.length || !Number.isFinite(session.startMs)) {
      return history;
    }

    if (scoringCacheRef.current.session !== session) {
      scoringCacheRef.current = { session, entries: new WeakMap() };
    }
    const cache = scoringCacheRef.current.entries;

    return history.map((entry) => {
      const cached = cache.get(entry);
      if (cached) {
        return cached;
      }

      const adjusted = adjustEntryToExpectedBars(entry, session);
      cache.set(entry, adjusted);
      return adjusted;
    });
  }, [history, session]);

  const progress = `${correctIndices.length} / ${activeNotes.length}`;
  const shiftedLessonNotes = shiftNotes(activeEvents, totalMidiShift);

  const rangeSuggestionText = getRangeSuggestionText(hasSavedPitchRange, rangeRecommendation);

  const disableApplyRangeDefaults = !rangeRecommendation
    || (rangeRecommendation.key === selectedKey && rangeRecommendation.octave === singOctave);

  function setSection(nextIndex) {
    const clamped = Math.max(0, Math.min(sections.length - 1, nextIndex));
    if (clamped === sectionIndexRef.current) {
      return;
    }

    sectionIndexRef.current = clamped;
    setSectionIndex(clamped);
    setIndex(0);
    setCorrectIndices([]);
    setSession(null);
    setBarResults({});
    setBarMissReasons({});
    evaluatedBarsRef.current = new Set();
    clearTrackingData();
  }

  function prepareSectionForAutoplay(nextIndex) {
    const clamped = Math.max(0, Math.min(sections.length - 1, nextIndex));
    if (clamped === sectionIndexRef.current) {
      return;
    }

    sectionIndexRef.current = clamped;
    setSectionIndex(clamped);
    setIndex(0);
    setCorrectIndices([]);
    setBarResults({});
    setBarMissReasons({});
    evaluatedBarsRef.current = new Set();
    clearTrackingData();
  }

  function getShiftedNotesForSection(targetSectionIndex) {
    const clamped = Math.max(0, Math.min(sections.length - 1, targetSectionIndex));
    const targetSection = sections[clamped] ?? sections[0];
    const targetEvents = targetSection?.notes ?? [];

    return targetEvents.map((note) => {
      if (note?.type === 'rest' || !Number.isFinite(note?.midi)) {
        return { ...note };
      }

      return {
        ...note,
        midi: note.midi + totalMidiShift,
      };
    });
  }

  function getMeasuresForSection(targetSectionIndex) {
    const clamped = Math.max(0, Math.min(sections.length - 1, targetSectionIndex));
    const targetSection = sections[clamped] ?? sections[0];
    return targetSection?.measures ?? null;
  }

  function handleAdvanceToNextSection() {
    const nextIndex = Math.min(sectionIndexRef.current + 1, sections.length - 1);
    if (nextIndex === sectionIndexRef.current) {
      return;
    }

    const nextShiftedNotes = getShiftedNotesForSection(nextIndex);
    const nextSectionMeasures = getMeasuresForSection(nextIndex);
    prepareSectionForAutoplay(nextIndex);
    void playMidiSequence(nextShiftedNotes, nextSectionMeasures);
  }

  function resetCurrentExerciseState() {
    setIndex(0);
    setCorrectIndices([]);
    setSession(null);
    setBarResults({});
    setBarMissReasons({});
    evaluatedBarsRef.current = new Set();
    clearTrackingData();
  }

  async function stopTargetPlayback() {
    const playback = playbackRef.current;
    playback.runId += 1;

    if (Array.isArray(playback.noteStops) && playback.noteStops.length) {
      playback.noteStops.forEach((stopNote) => {
        if (typeof stopNote === 'function') {
          try { stopNote(); } catch { }
        }
      });
      playback.noteStops = [];
    }

    if (playback.timeoutId) {
      globalThis.clearTimeout(playback.timeoutId);
      playback.timeoutId = null;
    }
    globalThis.clearInterval(playback.pumpId);
    playback.pumpId = null;
    if (typeof playback.resolveWait === 'function') {
      playback.resolveWait();
      playback.resolveWait = null;
    }

    setIsPlayingTarget(false);
  }

  async function handlePlayCadence() {
    await stopTargetPlayback();
    const context = getPianoAudioContext();
    await context.resume().catch(() => undefined);
    const beatSeconds = beatSecondsFromTempo(tempoBpm);
    const tonicMidi = tonicMidiFromKeyOctave(selectedKey, singOctave);
    let startAt = context.currentTime + AUDIO_START_OFFSET_SECONDS;
    CADENCE_CHORD_OFFSETS.forEach((offset) => {
      const chordRoot = tonicMidi + offset;
      TRIAD_INTERVALS.forEach((triadOffset) => {
        const stopNote = schedulePianoNote(context, midiToFrequencyHz(chordRoot + triadOffset), startAt, beatSeconds, CADENCE_CHORD_GAIN);
        if (typeof stopNote === 'function') {
          playbackRef.current.noteStops.push(stopNote);
        }
      });
      startAt += beatSeconds;
    });
  }

  function handleToggleOptions() {
    setOptionsOpen((open) => {
      const next = !open;
      if (next) {
        void stopTargetPlayback();
        resetCurrentExerciseState();
      }
      return next;
    });
  }

  function applyRangeDefaults() {
    if (!rangeRecommendation) {
      return;
    }

    setSelectedKey(rangeRecommendation.key);
    setSingOctave(rangeRecommendation.octave);
  }

  async function playMidiSequence(notes, playbackMeasures = sectionMeasures) {
    if (!notes.length) {
      return;
    }

    await stopTargetPlayback();
    clearTrackingData();
    const runId = playbackRef.current.runId + 1;
    playbackRef.current.runId = runId;
    playbackRef.current.noteStops = [];

    const promptNotes = shiftNotes(notes, promptMidiShift);

    const timeline = buildSingTimeline({
      notes,
      tempoBpm,
      singOctave,
      selectedKey,
      playTonicCadence,
      // Listening to the entire song first would mean minutes of waiting.
      hearExerciseFirst: hearExerciseFirst && !singWholeSong,
      gracePeriodPercent,
      countdownBeats: SING_COUNTDOWN_BEATS,
    });
    const tonicMidi = tonicMidiFromKeyOctave(selectedKey, singOctave);
    const expectedBars = karaokeLabelMode === 'solfege'
      ? timeline.expectedBars.map((bar) => ({
        ...bar,
        lyric: solfegeForChromaticOffset(bar.midi - tonicMidi),
      }))
      : timeline.expectedBars;

    const beatSeconds = beatSecondsFromTempo(tempoBpm);
    const chordStartSec = timeline.singStartSec + beatSeconds * SING_COUNTDOWN_BEATS;

    setIsPlayingTarget(true);
    const context = getPianoAudioContext();
    // Resume BEFORE anchoring the clock below — resuming a suspended context
    // can take a while (especially the very first time), and reading
    // context.currentTime before that completes would anchor the audio
    // later than the visual timeline, making the graph look "ahead".
    await context.resume().catch(() => undefined);

    // Single shared anchor: every bar's startSec (from buildSingTimeline) is
    // relative to this same instant. Playback uses audioBaseSec, the graph
    // and scoring use wallBaseMs — one clock pair, read back-to-back, so
    // they can't drift apart like two independently-walked counters could.
    const audioBaseSec = context.currentTime;
    const wallBaseMs = performance.now();

    evaluatedBarsRef.current = new Set();
    setIndex(0);
    setCorrectIndices([]);
    setBarResults({});
    setBarMissReasons({});
    setSession({
      startMs: wallBaseMs,
      singStartSec: timeline.singStartSec,
      stopScrollSec: timeline.stopScrollSec,
      playedBars: timeline.playedBars,
      expectedBars,
      chordMeasures: (chordModeEnabled && isSong && playbackMeasures?.length) ? transposeChordMeasures(playbackMeasures, keySemitoneShift) : null,
      chordStartSec,
      chordBeatSec: beatSeconds,
    });

    try {
      // Everything that should sound, as plain {time, note} data relative to the
      // shared anchor. Cadence and "preview" notes come straight from
      // buildSingTimeline; chords use the same beat grid as the guide melody.
      const events = [];
      for (const bar of timeline.playedBars) {
        if (bar.kind === 'cadence') {
          events.push({ atSec: bar.startSec, midi: bar.midi, durSec: bar.endSec - bar.startSec, gain: CADENCE_CHORD_GAIN });
        } else if (bar.kind === 'preview' && melodyEnabled && Number.isFinite(promptNotes[bar.index]?.midi)) {
          events.push({ atSec: bar.startSec, midi: promptNotes[bar.index].midi, durSec: bar.endSec - bar.startSec, gain: TARGET_NOTE_GAIN });
        }
      }
      if (melodyEnabled) {
        for (const bar of timeline.expectedBars) {
          if (Number.isFinite(promptNotes[bar.index]?.midi)) {
            events.push({ atSec: bar.startSec, midi: promptNotes[bar.index].midi, durSec: bar.noteEndSec - bar.startSec, gain: SING_GUIDE_NOTE_GAIN });
          }
        }
      }
      if (chordModeEnabled && isSong && playbackMeasures?.length) {
        for (const beat of buildBeatEvents(playbackMeasures, totalMidiShift)) {
          const atSec = chordStartSec + beat.beatIndex * beatSeconds;
          const durSec = beat.durationS ?? beatSeconds * NOTE_DURATION_RATIO;
          beat.midiNotes.forEach((midi) => events.push({ atSec, midi, durSec, gain: beat.gain }));
        }
      }
      events.sort((a, b) => a.atSec - b.atSec);

      // Only hand the next few seconds to Web Audio at a time, so a whole song
      // never has thousands of pending notes sitting in the audio graph.
      let nextEvent = 0;
      const pumpAudio = () => {
        const horizonSec = context.currentTime + AUDIO_LOOKAHEAD_SEC;
        while (nextEvent < events.length && audioBaseSec + events[nextEvent].atSec <= horizonSec) {
          const e = events[nextEvent++];
          const stopNote = schedulePianoNote(context, midiToFrequencyHz(e.midi), audioBaseSec + e.atSec, e.durSec, e.gain);
          if (typeof stopNote === 'function') {
            playbackRef.current.noteStops.push(stopNote);
          }
        }
      };
      pumpAudio();
      playbackRef.current.pumpId = globalThis.setInterval(pumpAudio, AUDIO_PUMP_INTERVAL_MS);

      const lastExpectedBar = timeline.expectedBars.at(-1);
      const lastEndSec = lastExpectedBar ? lastExpectedBar.noteEndSec : timeline.singStartSec;
      const totalDurationMs = Math.ceil((audioBaseSec + lastEndSec - context.currentTime) * 1000) + PLAYBACK_BUFFER_MS;
      await new Promise((resolve) => {
        playbackRef.current.resolveWait = resolve;
        playbackRef.current.timeoutId = globalThis.setTimeout(() => {
          playbackRef.current.timeoutId = null;
          playbackRef.current.resolveWait = null;
          resolve();
        }, totalDurationMs);
      });
    } finally {
      if (playbackRef.current.timeoutId) {
        globalThis.clearTimeout(playbackRef.current.timeoutId);
        playbackRef.current.timeoutId = null;
      }
      if (playbackRef.current.runId === runId) {
        globalThis.clearInterval(playbackRef.current.pumpId);
        playbackRef.current.pumpId = null;
      }
      playbackRef.current.resolveWait = null;
      playbackRef.current.noteStops = [];
      if (playbackRef.current.runId === runId) {
        setIsPlayingTarget(false);
      }
    }
  }

  useEffect(() => {
    if (!lesson) {
      return;
    }

    const persistedOptions = getTrainerOptionsForLesson(lesson, optionsKey);

    setSelectedKey(persistedOptions.selectedKey);
    setTempoBpm(persistedOptions.tempoBpm);
    setPlayTonicCadence(persistedOptions.playTonicCadence);
    setHearExerciseFirst(persistedOptions.hearExerciseFirst);
    setKaraokeLabelMode(persistedOptions.karaokeLabelMode ?? 'lyrics');
    setSingOctave(persistedOptions.singOctave);
    setToleranceCents(persistedOptions.toleranceCents);
    setGracePeriodPercent(persistedOptions.gracePeriodPercent);
    setInstrument(persistedOptions.instrument);
    setPromptOctaveShift(persistedOptions.promptOctaveShift ?? 0);

    setIndex(0);
    setCorrectIndices([]);
    sectionIndexRef.current = 0;
    setSectionIndex(0);
    setSession(null);
    setBarResults({});
    setBarMissReasons({});
    evaluatedBarsRef.current = new Set();
  }, [lesson]);

  useEffect(() => {
    if (!lesson) {
      return;
    }

    saveTrainerOptionsSettings({
      selectedKey,
      tempoBpm,
      playTonicCadence,
      hearExerciseFirst,
      karaokeLabelMode,
      singOctave,
      toleranceCents,
      gracePeriodPercent,
      instrument,
      promptOctaveShift,
    }, optionsKey);
  }, [lesson, optionsKey, playTonicCadence, hearExerciseFirst, karaokeLabelMode, selectedKey, singOctave, tempoBpm, toleranceCents, gracePeriodPercent, instrument, promptOctaveShift]);

  useEffect(() => {
    void loadInstrument(instrument);
  }, [instrument]);

  useEffect(() => () => {
    void stopTargetPlayback();
  }, []);

  useEffect(() => {
    historyRef.current = scoringHistory;
  }, [scoringHistory]);

  useEffect(() => {
    if (!session?.expectedBars?.length) {
      return;
    }

    const timerId = globalThis.setInterval(() => {
      const elapsedSec = (performance.now() - session.startMs) / 1000;
      if (!Number.isFinite(elapsedSec) || elapsedSec < 0) {
        return;
      }

      for (const bar of session.expectedBars) {
        if (elapsedSec < bar.scoreEndSec || evaluatedBarsRef.current.has(bar.id)) {
          continue;
        }

        evaluatedBarsRef.current.add(bar.id);
        const evaluation = evaluateBarMatch({
          bar,
          history: historyRef.current,
          sessionStartMs: session.startMs,
          toleranceCents,
        });
        const matched = evaluation.matched;

        setBarResults((previous) => {
          if (previous[bar.id] === matched) {
            return previous;
          }
          return { ...previous, [bar.id]: matched };
        });

        setBarMissReasons((previous) => {
          if (matched) {
            if (!(bar.id in previous)) {
              return previous;
            }
            const next = { ...previous };
            delete next[bar.id];
            return next;
          }

          if (previous[bar.id] === evaluation.reason) {
            return previous;
          }
          return { ...previous, [bar.id]: evaluation.reason };
        });

        applyBarEvaluation({
          bar,
          matched,
          activeNotesLength: activeNotes.length,
          setCorrectIndices,
          setIndex,
        });
      }
    }, 60);

    return () => {
      globalThis.clearInterval(timerId);
    };
  }, [activeNotes.length, session, toleranceCents]);

  if (!lesson) {
    return (
      <div className="card controls">
        <p>Lesson not found.</p>
        <Link className="button secondary home-icon-button" to="/lessons" title="Back to lessons" aria-label="Back to lessons">⌂</Link>
      </div>
    );
  }

  return (
    <div className="trainer-grid">
      <div className="card controls">
        <div className="lesson-title-row sing-title-row">
          <h3>{lesson.name} · Sing V2</h3>
          <div className="trainer-detected-note sing-title-detected">
            <span>Detected note: </span>
            <strong>{current.note}</strong>
          </div>
          {canPageSections && !singWholeSong ? (
            <small>{`Measures ${sectionIndex * measureWindowSize + 1}–${Math.min((sectionIndex + 1) * measureWindowSize, lesson.measures.length)} of ${lesson.measures.length} · Key ${selectedKey}`}</small>
          ) : <span className="sing-title-spacer" />}
        </div>

        {isDebug ? (
          <DetectorLogDebugControls
            detectorLogSummary={detectorLogSummary}
            clearDetectorLog={clearDetectorLog}
            getDetectorLogRows={getDetectorLogRows}
            filePrefix="sing-trainer-v2"
          />
        ) : null}

        <SingTrainingOptionsSection
          optionsOpen={optionsOpen}
          onToggleOptions={handleToggleOptions}
          allowedKeys={allowedKeys}
          selectedKey={selectedKey}
          onSelectedKeyChange={setSelectedKey}
          tempoRange={tempoRange}
          tempoBpm={tempoBpm}
          onTempoBpmChange={setTempoBpm}
          allowedOctaves={allowedOctaves}
          singOctave={singOctave}
          onSingOctaveChange={setSingOctave}
          playTonicCadence={playTonicCadence}
          onPlayTonicCadenceChange={setPlayTonicCadence}
          hearExerciseFirst={hearExerciseFirst}
          onHearExerciseFirstChange={setHearExerciseFirst}
          karaokeLabelMode={karaokeLabelMode}
          onKaraokeLabelModeChange={setKaraokeLabelMode}
          rangeSuggestionText={rangeSuggestionText}
          onApplyRangeDefaults={applyRangeDefaults}
          disableApplyRangeDefaults={disableApplyRangeDefaults}
          instrument={instrument}
          onInstrumentChange={setInstrument}
          toleranceCents={toleranceCents}
          onToleranceCentsChange={setToleranceCents}
          gracePeriodPercent={gracePeriodPercent}
          onGracePeriodPercentChange={setGracePeriodPercent}
          promptOctaveShift={promptOctaveShift}
          onPromptOctaveShiftChange={(value) => {
            if (validPromptOctaveShifts.includes(value)) {
              setPromptOctaveShift(value);
            }
          }}
          validPromptOctaveShifts={validPromptOctaveShifts}
        />

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            className={`button secondary${melodyEnabled ? ' chord-mode-active' : ''}`}
            style={{ fontSize: 12, padding: '3px 10px' }}
            onClick={() => setMelodyEnabled((v) => !v)}
            title={melodyEnabled ? 'Guide melody on — click to mute' : 'Guide melody off — click to enable'}
          >
            ♪ Melody {melodyEnabled ? 'On' : 'Off'}
          </button>
          {isSong && (
            <button
              type="button"
              className={`button secondary${chordModeEnabled ? ' chord-mode-active' : ''}`}
              style={{ fontSize: 12, padding: '3px 10px' }}
              onClick={() => setChordModeEnabled((v) => !v)}
              title={chordModeEnabled ? 'Chord accompaniment on — click to mute' : 'Chord accompaniment off — click to enable'}
            >
              ♩ Chords {chordModeEnabled ? 'On' : 'Off'}
            </button>
          )}
          {canPageSections ? (
            <label
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: '#64748b' }}
              title="Sing the entire song in one continuous pass instead of paging through sections"
            >
              <input
                type="checkbox"
                checked={singWholeSong}
                onChange={(e) => {
                  const next = e.target.checked;
                  setSingWholeSong(next);
                  sectionIndexRef.current = 0;
                  setSectionIndex(0);
                }}
              />
              {' '}Sing whole song
            </label>
          ) : null}
          {!singWholeSong ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, background: '#1e293b', borderRadius: 8, padding: '2px 8px' }}>
            <span style={{ fontSize: 11, color: '#64748b', marginRight: 2 }}>Measures</span>
            <button type="button" className="button secondary" style={{ padding: '2px 8px', fontSize: 13 }}
              onClick={() => { setMeasureWindowSize((w) => Math.max(1, w - 1)); sectionIndexRef.current = 0; setSectionIndex(0); }}
              disabled={measureWindowSize <= 1} title="Fewer measures per section">−</button>
            <span style={{ minWidth: 18, textAlign: 'center', fontSize: 13 }}>{measureWindowSize}</span>
            <button type="button" className="button secondary" style={{ padding: '2px 8px', fontSize: 13 }}
              onClick={() => { setMeasureWindowSize((w) => Math.min(8, w + 1)); sectionIndexRef.current = 0; setSectionIndex(0); }}
              disabled={measureWindowSize >= 8} title="More measures per section">+</button>
          </div>
          ) : null}
          <button
            type="button"
            className="button secondary"
            onClick={() => {
              const firstShiftedNotes = getShiftedNotesForSection(0);
              const firstSectionMeasures = getMeasuresForSection(0);
              prepareSectionForAutoplay(0);
              void playMidiSequence(firstShiftedNotes, firstSectionMeasures);
            }}
            title="Start song over"
            aria-label="Start song over"
          >
            Restart
          </button>
          {canPageSections && !singWholeSong ? (
            <button
              type="button"
              className="button secondary"
              onClick={() => {
                const prevIndex = Math.max(0, sectionIndex - 1);
                if (prevIndex === sectionIndex) {
                  return;
                }
                const prevShiftedNotes = getShiftedNotesForSection(prevIndex);
                const prevSectionMeasures = getMeasuresForSection(prevIndex);
                setSection(prevIndex);
                void playMidiSequence(prevShiftedNotes, prevSectionMeasures);
              }}
              disabled={sectionIndex <= 0}
              title="Previous section"
              aria-label="Previous section"
            >
              ⏮
            </button>
          ) : null}

          <button
            type="button"
            className="button"
            onClick={() => void playMidiSequence(shiftedLessonNotes)}
            title="Play target notes"
            aria-label="Play target notes"
          >
            ▶
          </button>
          {canPageSections && !singWholeSong ? (
            <button
              type="button"
              className="button secondary"
              onClick={handleAdvanceToNextSection}
              disabled={sectionIndex >= sections.length - 1}
              title="Next section"
              aria-label="Next section"
            >
              ⏭
            </button>
          ) : null}
                    <button
            type="button"
            className="button secondary"
            onClick={() => void handlePlayCadence()}
            title="Play tonic cadence (I–IV–V–IV)"
            aria-label="Play tonic cadence"
          >
            ♩
          </button>

          <Link
            className="button secondary home-icon-button"
            to="/lessons"
            title="Back to lessons"
            aria-label="Back to lessons"
          >
            ⌂
          </Link>
        </div>
      </div>

      <div className="card controls trainer-input-panel">
        <div className="input-header">
          <h3>Input</h3>
          <div className="input-progress">
            <span className="progress-text">{progress}</span>
            {!singWholeSong ? (
              <div className="progress-dots" aria-label="Sequence progress">
                {activeNotes.map((note, noteIndex) => {
                  const isCurrent = noteIndex === index;
                  const isCorrect = correctIndices.includes(noteIndex);
                  const shiftedMidi = note.midi + totalMidiShift;
                  const noteOctave = Math.floor(shiftedMidi / SEMITONES_PER_OCTAVE) - 1;
                  const tonicMidi = tonicMidiFromKeyOctave(selectedKey, singOctave);
                  const relativeSemitones = shiftedMidi - tonicMidi;
                  const computedSolfege = solfegeForChromaticOffset(relativeSemitones);
                  const label = computedSolfege
                    ? `${computedSolfege}${noteOctave}`
                    : midiToNoteLabel(shiftedMidi);
                  return (
                    <span
                      key={note.id ?? `${note.midi}-${noteIndex}`}
                      className={`note-chip ${isCurrent ? 'current' : ''} ${isCorrect ? 'correct' : 'pending'}`}
                    >
                      {isCorrect ? label : '_'}
                    </span>
                  );
                })}
              </div>
            ) : null}
          </div>
        </div>

        <KaraokeOverlay
          sessionStartMs={session?.startMs}
          stopScrollSec={session?.stopScrollSec}
          expectedBars={session?.expectedBars ?? []}
        />

        <SingInputGraphV2
          minFrequencyHz={55}
          maxFrequencyHz={1200}
          toleranceCents={toleranceCents}
          history={scoringHistory}
          sessionStartMs={session?.startMs}
          singStartSec={session?.singStartSec}
          stopScrollSec={session?.stopScrollSec}
          playedBars={session?.playedBars ?? []}
          expectedBars={session?.expectedBars ?? []}
          barResults={barResults}
          barMissReasons={barMissReasons}
          chordMeasures={session?.chordMeasures ?? null}
          chordStartSec={session?.chordStartSec ?? 0}
          chordBeatSec={session?.chordBeatSec ?? 0}
        />
      </div>
    </div>
  );
}

function adjustEntryToExpectedBars(entry, session) {
  if (!Number.isFinite(entry?.timeMs) || !Number.isFinite(entry?.midi)) {
    return entry;
  }

  const relativeSec = (entry.timeMs - session.startMs) / 1000;
  const referenceMidi = getReferenceMidiForTime(relativeSec, session.expectedBars);
  if (!Number.isFinite(referenceMidi)) {
    // Outside any note window (rest) — suppress the point so mis-detected
    // harmonics or noise between notes don't pollute the graph.
    return { ...entry, midi: null, pitchHz: null, voiced: false };
  }

  const normalizedMidi = nearestMidiByOctave(entry.midi, referenceMidi);
  if (!Number.isFinite(normalizedMidi) || normalizedMidi === entry.midi) {
    return entry;
  }

  return {
    ...entry,
    midi: normalizedMidi,
    pitchHz: midiToFrequencyHz(normalizedMidi),
  };
}

const REFERENCE_WINDOW_PAD_SEC = 0.25;

// expectedBars are in time order, so binary-search for the first bar whose
// padded window hasn't ended yet instead of scanning them all.
function getReferenceMidiForTime(relativeSec, expectedBars) {
  if (!Number.isFinite(relativeSec) || !Array.isArray(expectedBars) || !expectedBars.length) {
    return null;
  }

  let low = 0;
  let high = expectedBars.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (expectedBars[mid].endSec + REFERENCE_WINDOW_PAD_SEC < relativeSec) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }

  const bar = expectedBars[low];
  if (bar && relativeSec >= bar.startSec - REFERENCE_WINDOW_PAD_SEC) {
    return bar.midi;
  }
  return null;
}
