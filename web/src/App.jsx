import React, { useEffect } from 'react';
import { NavLink, Route, Routes } from 'react-router-dom';
import { loadPiano } from './lib/pianoSynth';
import { LessonsPage } from './pages/LessonsPage';
import { TrainerPage } from './pages/TrainerPage';
import { SingTrainerV2Page } from './pages/SingTrainerV2Page';
import { JamPracticePage } from './pages/JamPracticePage';
import { PitchLabPage } from './pages/PitchLabPage';
import { PitchRangePage } from './pages/PitchRangePage';
import { PitchMatchPage } from './pages/PitchMatchPage';
import { PitchSelfJudgePage } from './pages/PitchSelfJudgePage';
import { PitchStabilityPage } from './pages/PitchStabilityPage';
import { SingGraphV2LabPage } from './pages/SingGraphV2LabPage';
import { SongBuilderPage } from './pages/SongBuilderPage';
import { HomePage } from './pages/HomePage';
import { EarTrainingPage } from './pages/EarTrainingPage';
import { FretboardGamePage } from './pages/FretboardGamePage';
import { FretboardLessonMenuPage } from './pages/FretboardLessonMenuPage';
import { AdaptiveDirectionPage } from './pages/AdaptiveDirectionPage';
import { VoiceTuningCalibrationPage } from './pages/VoiceTuningCalibrationPage';
import { ScalesExercisePage } from './pages/ScalesExercisePage';

export function App() {
  useEffect(() => { loadPiano(); }, []);

  return (
    <div className="app-shell">
      <header className="topbar">
        <NavLink to="/" end className="topbar-brand">Music Trainer</NavLink>
        <nav>
          <NavLink to="/" end>Home</NavLink>
          <NavLink to="/lessons">Lessons</NavLink>
          <NavLink to="/jam">Jam</NavLink>
          <NavLink to="/song-builder">Song Builder</NavLink>
          <NavLink to="/pitch-match">Pitch Match</NavLink>
          <NavLink to="/pitch-stability">Pitch Stability</NavLink>
          <NavLink to="/pitch-match/self-judge">Pitch Self-Judge</NavLink>
          <NavLink to="/pitch-range">Vocal Range</NavLink>
          <NavLink to="/ear-training">Ear Training</NavLink>
          <NavLink to="/ear-training/direction">Direction Training</NavLink>
          <NavLink to="/ear-training/voice-calibration">Voice Calibration</NavLink>
          <NavLink to="/scales">Scales</NavLink>
          <NavLink to="/fretboard-game">Fretboard Game</NavLink>
        </nav>
      </header>

      <main className="page-body">
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/lessons" element={<LessonsPage />} />
          <Route path="/trainer/:lessonId" element={<TrainerPage />} />
          <Route path="/trainer/:lessonId/sing" element={<SingTrainerV2Page />} />
          <Route path="/trainer/:lessonId/sing-v2" element={<SingTrainerV2Page />} />
          <Route path="/jam" element={<JamPracticePage />} />
          <Route path="/jam/:lessonId" element={<JamPracticePage />} />
          <Route path="/pitch-lab" element={<PitchLabPage />} />
          <Route path="/pitch-range" element={<PitchRangePage />} />
          <Route path="/pitch-match" element={<PitchMatchPage />} />
          <Route path="/pitch-stability" element={<PitchStabilityPage />} />
          <Route path="/pitch-match/self-judge" element={<PitchSelfJudgePage />} />
          <Route path="/pitch-lab" element={<PitchLabPage />} />
          <Route path="/sing-graph-v2" element={<SingGraphV2LabPage />} />
          <Route path="/song-builder" element={<SongBuilderPage />} />
          <Route path="/ear-training" element={<EarTrainingPage />} />
          <Route path="/ear-training/direction" element={<AdaptiveDirectionPage />} />
          <Route path="/ear-training/voice-calibration" element={<VoiceTuningCalibrationPage />} />
          <Route path="/scales" element={<ScalesExercisePage />} />
          <Route path="/fretboard-game" element={<FretboardLessonMenuPage />} />
          <Route path="/fretboard-game/:lessonId" element={<FretboardGamePage />} />
        </Routes>
      </main>
    </div>
  );
}
