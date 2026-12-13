/**
 * KaraokeOverlay — displays lyric syllables for the current section,
 * highlighting the active syllable in real-time using a rAF loop against
 * the Web Audio / performance clock.
 *
 * Only the lyrics for the measure currently being sung (plus a few
 * upcoming measures) are shown at once — not the whole section/song —
 * so long "sing whole song" sessions don't dump every lyric on screen.
 *
 * Props:
 *   sessionStartMs     performance.now() timestamp for t=0 of the session
 *   stopScrollSec      session end time in seconds (relative to startMs)
 *   expectedBars       array from buildSingTimeline, may contain .lyric
 *                      and .measureIndex fields
 *   measureWindowSize  number of measures' worth of lyrics to keep visible
 *                      at once, starting from the measure being sung
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';

export function KaraokeOverlay({ sessionStartMs, stopScrollSec, expectedBars, measureWindowSize = 4 }) {
  const [activeIdx, setActiveIdx] = useState(-1);
  const [anchorIdx, setAnchorIdx] = useState(0);
  const rafRef = useRef(null);

  // Only bars that carry lyric text
  const lyricBars = useMemo(
    () => (expectedBars ?? []).filter((b) => b.lyric),
    [expectedBars],
  );

  const orderById = useMemo(() => {
    const map = new Map();
    lyricBars.forEach((bar, i) => map.set(bar.id, i));
    return map;
  }, [lyricBars]);

  useEffect(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);

    if (!lyricBars.length || !Number.isFinite(sessionStartMs)) {
      setActiveIdx(-1);
      setAnchorIdx(0);
      return undefined;
    }

    function tick() {
      const nowSec = (performance.now() - sessionStartMs) / 1000;

      let found = -1;
      for (let i = 0; i < lyricBars.length; i++) {
        if (nowSec >= lyricBars[i].startSec && nowSec < lyricBars[i].endSec) {
          found = i;
          break;
        }
      }
      setActiveIdx(found);
      // Keep the visible-measure window anchored to the last bar that was
      // actually active, so it doesn't collapse during the small gaps
      // between notes.
      if (found !== -1) {
        setAnchorIdx(found);
      }

      if (!Number.isFinite(stopScrollSec) || nowSec < stopScrollSec) {
        rafRef.current = requestAnimationFrame(tick);
      }
    }

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [sessionStartMs, stopScrollSec, lyricBars]);

  const anchorMeasureIndex = lyricBars[anchorIdx]?.measureIndex;

  const visibleBars = useMemo(() => {
    if (!Number.isFinite(anchorMeasureIndex)) {
      return lyricBars;
    }
    return lyricBars.filter((bar) => (
      Number.isFinite(bar.measureIndex)
      && bar.measureIndex >= anchorMeasureIndex
      && bar.measureIndex < anchorMeasureIndex + measureWindowSize
    ));
  }, [lyricBars, anchorMeasureIndex, measureWindowSize]);

  if (!lyricBars.length) return null;

  return (
    <div className="karaoke-overlay" aria-live="off">
      {visibleBars.map((bar) => {
        const order = orderById.get(bar.id);
        const isPast = activeIdx >= 0 && order < activeIdx;
        const isActive = order === activeIdx;
        return (
          <span
            key={bar.id}
            className={[
              'karaoke-word',
              isActive ? 'karaoke-word--active' : '',
              isPast ? 'karaoke-word--past' : '',
            ].filter(Boolean).join(' ')}
          >
            {bar.lyric}
          </span>
        );
      })}
    </div>
  );
}

KaraokeOverlay.propTypes = {
  sessionStartMs: PropTypes.number,
  stopScrollSec: PropTypes.number,
  expectedBars: PropTypes.arrayOf(
    PropTypes.shape({
      id: PropTypes.string.isRequired,
      startSec: PropTypes.number.isRequired,
      endSec: PropTypes.number.isRequired,
      lyric: PropTypes.string,
      measureIndex: PropTypes.number,
    }),
  ),
  measureWindowSize: PropTypes.number,
};
