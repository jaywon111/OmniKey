import React, { useEffect, useState } from 'react';
import ClockFace from './ClockFace.jsx';
import { clockReading, MAX_SAMPLE_AGE } from './vault-clock.js';
import { Time } from './ui';
import './instrument.css';

function useSampleAge(sampleAt, running) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!running) return;
    let timer;
    function tick() {
      clearTimeout(timer);
      if (document.hidden) return;
      const time = performance.now();
      setNow(time);
      const elapsed = Math.max(0, time - sampleAt);
      if (elapsed < MAX_SAMPLE_AGE * 1000) timer = window.setTimeout(tick, 1000 - elapsed % 1000);
    }
    tick();
    document.addEventListener('visibilitychange', tick);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', tick); };
  }, [sampleAt, running]);
  return Math.max(0, (now - sampleAt) / 1000);
}

export default function LiveClock({ vault, release, sampleAt, stale }) {
  const terminal = release.kind === 'closed' || release.kind === 'distributed';
  const sampled = Number.isFinite(sampleAt);
  const age = useSampleAge(sampled ? sampleAt : 0, sampled && !terminal && !stale);
  const clock = clockReading(vault, release, age, stale || !sampled);
  const heartbeat = !clock.paused && !terminal ? vault.blockTime : null;
  return <section className="vault-instrument" aria-label="Vault clock" data-phase={clock.phase}>
    <div className="instrument-head"><h2>Vault clock</h2><span className="instrument-state" role="status"><i aria-hidden="true"/>{clock.phaseLabel}</span></div>
    <ClockFace {...clock} interval={vault.intervalSeconds} grace={vault.graceSeconds} pulseKey={heartbeat}/>
    <div className="instrument-foot"><span>{clock.paused ? 'Clock paused · last Base read' : terminal ? 'Final state on Base' : clock.boundary ? 'Waiting for the next Base block' : 'Latest Base block'}</span><Time seconds={vault.blockTime} clock/></div>
    {!terminal && <p className="instrument-note">{clock.paused ? 'Showing the last confirmed time. Refresh the vault to update it.' : 'Seconds are estimated between blocks. Base confirms each change of state.'}</p>}
  </section>;
}
