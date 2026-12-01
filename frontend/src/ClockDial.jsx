import React from 'react';

const CX = 240, CY = 166, FROM = 174, SWEEP = 192, R = 137;
function point(r, progress) {
  const a = (FROM + progress * SWEEP) * Math.PI / 180;
  return `${(CX + r * Math.cos(a)).toFixed(2)} ${(CY + r * Math.sin(a)).toFixed(2)}`;
}
function arc(r, start, end) {
  return `M${point(r, start)}A${r} ${r} 0 ${SWEEP * (end - start) > 180 ? 1 : 0} 1 ${point(r, end)}`;
}
const marks = Array.from({ length: 81 }, (_, i) => `M${point(i % 8 ? 148 : 143, i / 80)}L${point(153, i / 80)}`).join('');
const beat = 'M206 83h18l4-3 4 5 6-15 6 23 5-13 4 3h21';

/** @param {{interval:number, grace:number, progress:number, stopped:boolean, pulseKey?:number|null}} props */
export default function ClockDial({ interval, grace, progress, stopped, pulseKey = null }) {
  const cutoff = interval / (interval + grace);
  const warning = Math.ceil(interval * 80 / 100) / (interval + grace);
  return <svg className="clock-engraving" viewBox="0 0 480 195" fill="none" aria-hidden="true" focusable="false">
    <path className="clock-register" d="M8 170h55m354 0h55M29 165v10m422-10v10M28 36h8m-4-4v8m412-4h8m-4-4v8"/>
    <path className="clock-hairline" d={arc(118, 0, 1)}/><path className="clock-indices" d={marks}/>
    <path className="clock-track" d={arc(R, 0, 1)}/>
    {grace > 0 && <path className="clock-grace" d={arc(R, cutoff, 1)}/>}
    {!stopped && progress > 0 && <path className="clock-trace" d={arc(R, 0, progress)}/>}
    <path className="clock-cut" d={`M${point(131, warning)}L${point(157, warning)}`}/>
    {!stopped && <g className="clock-hand" aria-hidden="true" style={{ transform: `rotate(${FROM + SWEEP * progress}deg)` }}>
      <path d="M368 166h20"/><circle cx={CX + R} cy={CY} r="4"/>
    </g>}
    {!stopped && <path className="clock-beat-rail" d={beat}/>}
    {pulseKey !== null && <path key={pulseKey} className="clock-beat" aria-hidden="true" d={beat}/>}
  </svg>;
}
