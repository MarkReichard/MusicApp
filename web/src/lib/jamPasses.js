/**
 * Pass logic for jam practice: which part the user plays on each pass through
 * the tune, and which audio events the app should schedule for it.
 *
 * Kept free of audio and React code so it can be reasoned about (and tested)
 * on its own.
 */

/** Which part the user plays on a given pass (0-based); the app plays the other one. */
export function rolesForPass(userPlays, pass) {
  let user;
  if (userPlays === 'chords') {
    user = 'chords';
  } else if (userPlays === 'alternate-chords-first') {
    user = pass % 2 === 0 ? 'chords' : 'melody';
  } else if (userPlays === 'alternate-melody-first') {
    user = pass % 2 === 0 ? 'melody' : 'chords';
  } else {
    user = 'melody';
  }
  return { user, app: user === 'melody' ? 'chords' : 'melody' };
}

/**
 * Lays whole passes end to end on one beat grid, so looping is seamless.
 * Each pass sounds only the app's part for that pass.
 *
 * `melody` and `chords` are {atSec, ...} events in time order, relative to the
 * start of a pass. takeDue(horizonSec) returns the events that fall before the
 * horizon (absolute times); getUserPlays/getRepeat are read each call so the
 * controls can change mid-tune.
 */
export function createPassScheduler({ melody, chords, passSec, audioBaseSec, getUserPlays, getRepeat }) {
  let pass = 0;
  let index = 0;
  // The pass that is the last one scheduled, once Repeat is off; null while more may follow.
  let lastPass = null;

  function takeDue(horizonSec) {
    const due = [];
    for (;;) {
      const passOriginSec = audioBaseSec + pass * passSec;
      if (passOriginSec > horizonSec) break;

      const part = rolesForPass(getUserPlays(), pass).app === 'melody' ? melody : chords;
      while (index < part.length && passOriginSec + part[index].atSec <= horizonSec) {
        due.push({ ...part[index], atSec: passOriginSec + part[index].atSec });
        index += 1;
      }
      if (index < part.length) break;

      if (!getRepeat()) {
        lastPass = pass;
        break;
      }
      lastPass = null;
      pass += 1;
      index = 0;
    }
    return due;
  }

  return { takeDue, getLastPass: () => lastPass };
}
