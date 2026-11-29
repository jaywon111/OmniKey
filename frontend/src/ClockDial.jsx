import React from 'react';
import { durationText } from './model';

const center = [195, 120];
const startAngle = 132;
const sweep = 276;

function point(radius, progress) {
  const angle = (startAngle + sweep * progress) * Math.PI / 180;
  return [center[0] + Math.cos(angle) * radius, center[1] + Math.sin(angle) * radius];
}

function arc(radius, from, to) {
  return `M${point(radius, from).join(' ')} A${radius} ${radius} 0 ${sweep * (to - from) > 180 ? 1 : 0} 1 ${point(radius, to).join(' ')}`;
}

const ticks = Array.from({ length: 61 }, (_, i) => {
  const major = i % 5 === 0;
  return `M${point(major ? 96 : 100, i / 60).join(' ')} L${point(106, i / 60).join(' ')}`;
}).join(' ');

// A second, read-only view of the native scrubber's state. All values are also
// available as text in the timeline and the range input's accessible label.
export default function ClockDial({ elapsed, interval, grace, warningAt, phase }) {
  const span = interval + grace;
  const progress = elapsed / span;
  const cutoff = interval / span;
  const warning = warningAt / span;
  const [x, y] = point(86, progress);
  const [value, unit] = durationText(elapsed, 1).split(' ');

  return <div className="dial-art" aria-hidden="true" data-phase={phase}>
    <svg viewBox="0 0 390 237" fill="none" focusable="false">
      <path className="dial-field" d="M13 120h69m226 0h69M195 7v9m0 197v16M18 116v8m354-8v8M51 60v8m-4-4h8m280 108v8m-4-4h8M51 172v8m-4-4h8m280-120v8m-4-4h8"/>
      <path className="dial-field dial-ticks" d={ticks}/>
      <path className="dial-inner" d={arc(73, 0, 1)}/>
      <path className="dial-remainder" d={arc(86, 0, cutoff)}/>
      {grace > 0 && <path className="dial-grace" d={arc(86, cutoff, 1)}/>}
      {progress > 0 && <path className="dial-progress" d={arc(86, 0, Math.min(progress, cutoff))}/>}
      <path className="dial-warning" d={`M${point(80, warning).join(' ')} L${point(110, warning).join(' ')}`}/>
      <circle className="dial-end" cx={point(86, 1)[0]} cy={point(86, 1)[1]} r="3.5"/>
      <circle className="dial-cursor-ring" cx={x} cy={y} r="10"/>
      <circle className="dial-cursor" cx={x} cy={y} r="5"/>
    </svg>
    <div className="dial-value"><strong>{value}</strong><span>{unit} since check-in</span></div>
  </div>;
}
