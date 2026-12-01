import React from 'react';
import { clockDigits } from './vault-clock.js';
import ClockDial from './ClockDial';

const units = ['Days', 'Hours', 'Min', 'Sec'];
const terminalWords = { closed: 'Closed', distributed: 'Released', pending: 'Requested', triggered: 'In progress', eligible: 'Window ended' };

// The SVG is just the engraving. Its numeral, units, caption and state are HTML;
// neither the illustration nor a pulse can capture focus, gestures or hover.
/** @param {{phase:string, seconds:number|null, caption:string, progress:number, interval:number, grace:number, pulseKey?:number|null}} props */
export default function ClockFace({ phase, seconds, caption, progress, interval, grace, pulseKey = null }) {
  const stopped = phase === 'closed' || phase === 'distributed';
  return <div className="clock-face" data-phase={phase}>
    <ClockDial {...{ interval, grace, progress, stopped, pulseKey }}/>
    <div className="clock-text">
      {seconds !== null ? <div className="clock-digits" role="timer" aria-live="off" aria-label={caption}>
        {clockDigits(seconds).map((value, i) => <div key={units[i]}>{i > 0 && <i className="clock-separator" aria-hidden="true"/>}<strong data-long={value.length > 2}>{value}</strong><small>{units[i]}</small></div>)}
      </div> : <strong className="clock-outcome">{terminalWords[phase]}</strong>}
      <p className="clock-caption">{caption}</p>
    </div>
  </div>;
}
