// The bell of a phone that was tapped: off until its owner turns it on, made by the browser with no sound file.

export function bell() {
  /** @type {AudioContext | undefined} */
  let audio;
  let on = false;
  return {
    get on() {
      return on;
    },
    /** A browser lets a page sound only after a tap: call this from one. */
    toggle() {
      on = !on;
      if (!on) return;
      audio ??= new AudioContext();
      void audio.resume();
    },
    ring() {
      if (!on || !audio) return;
      for (const after of [0, 0.4, 0.8]) {
        const at = audio.currentTime + after;
        const tone = audio.createOscillator();
        const gain = audio.createGain();
        tone.frequency.value = 880;
        gain.gain.setValueAtTime(0.3, at);
        gain.gain.exponentialRampToValueAtTime(0.001, at + 0.3);
        tone.connect(gain).connect(audio.destination);
        tone.start(at);
        tone.stop(at + 0.3);
      }
    },
  };
}
