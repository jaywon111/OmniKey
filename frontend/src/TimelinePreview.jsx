import React, { useId, useState } from 'react';
import { durationText, ethText, horizon, machineTime, payouts, percent, phaseAt } from './model';
import { Button, Disclosure, Icon, Time } from './ui';
import ClockFace from './ClockFace';
import { CHAINS } from './config';

function timelineMoments(timingOnly) {
  return [
    { key: 'active', label: 'Check-in window', short: 'Check-in', description: 'Check in before the window ends to restart the clock.' },
    { key: 'warning', label: '80% of the window', short: '80% mark', description: timingOnly
      ? 'Four fifths of the check-in window have passed. You can still check in.'
      : 'The watcher can record a warning from this point. It is not a personal reminder.' },
    { key: 'grace', label: 'Grace buffer', short: 'Grace buffer', description: 'The check-in window has ended. The owner can still check in during this extra time.' },
    { key: 'eligible', label: timingOnly ? 'Timing window ends' : 'Release can be requested', short: timingOnly ? 'Window ends' : 'Release', description: timingOnly
      ? 'Both windows have ended. This vault does not support automated release.'
      : 'Anyone can request release now. Funds only move after the network confirms a payout.' },
  ];
}

function TimelineScrub({ interval, grace, start, observedAt, timingOnly, featured, absoluteMilestones }) {
  const id = useId();
  const [picked, setPicked] = useState(null);
  const times = horizon(start, interval, grace);
  const span = interval + grace;
  const elapsed = Math.min(span, Math.max(0, picked ?? (observedAt === null ? 0 : observedAt - start)));
  const timestamp = start + elapsed;
  const phase = phaseAt(times, timestamp);
  const moments = timelineMoments(timingOnly);
  const moment = moments.find(stage => stage.key === phase);
  return <>
    {featured && <ClockFace phase={phase} interval={interval} grace={grace} progress={elapsed / span}
      seconds={phase === 'eligible' ? null : Math.max(0, (phase === 'grace' ? times.eligible : times.grace) - timestamp)}
      caption={phase === 'eligible' ? 'End of this example schedule' : phase === 'grace' ? 'Left in the grace buffer' : 'Until check-in is due'}/>}
    <div className="timeline-scrubber">
      <div className="scrub-reading">
        <label htmlFor={id}>Time since check-in</label>
        <span>+{durationText(elapsed, 4)}</span>
      </div>
      <div className="scrub-track" style={/** @type {React.CSSProperties} */ ({ '--scrub-progress': `${100 * elapsed / span}%` })}>
        <div className="scrub-ticks" aria-hidden="true">{moments.filter(({ key }) => grace || key !== 'grace').map(({ key }) => <i key={key} style={{ left: `${100 * (times[key] - start) / span}%` }}/>)}</div>
        <input type="range" id={id} min={0} max={span} step={1} value={elapsed} onChange={event => setPicked(Number(event.target.value))} aria-valuetext={`${moment.label}, ${durationText(elapsed, 4)} after check-in, ${machineTime(timestamp)}`}/>
      </div>
      <div className="milestones" role="group" aria-label="Jump to a point on the timeline">
        {moments.map(({ key, label, short }) => <button key={key} type="button" data-phase={key} aria-pressed={key === phase} disabled={key === 'grace' && grace === 0} onClick={() => setPicked(times[key] - start)}>
          <strong>{featured ? short : label}</strong>
          {key === 'grace' && grace === 0 ? <small>No buffer</small> : absoluteMilestones && !featured ? <Time seconds={times[key]}/> : <small>{durationText(times[key] - start, 4)}</small>}
        </button>)}
      </div>
    </div>
    <div className="timeline-stage" data-phase={phase}>
      <div aria-live="polite"><h3>{moment.label}</h3><p>{moment.description}</p></div>
      {observedAt !== null && picked !== null && <Button className="text-link" variant="quiet" onClick={() => setPicked(null)}>Reset preview</Button>}
      {absoluteMilestones && <div className="timeline-date"><span>Preview time</span><Time seconds={timestamp}/></div>}
    </div>
  </>;
}

function PayoutPreview({ deposit, shares, balanced }) {
  if (deposit == null || deposit === 0n) return null;
  const preview = balanced ? payouts(deposit, shares) : null;
  return <div className="timeline-payout">
    <h3>Estimated ETH shares</h3>
    {preview ? <>
      <dl className="payout-rows">{shares.map((bps, index) => <div key={index}><dt>Person {index + 1} <span>{percent(bps)}</span></dt><dd>{ethText(preview.amounts[index])} ETH</dd></div>)}
        {preview.remainder > 0n && <div><dt>Owner’s remainder</dt><dd>{ethText(preview.remainder)} ETH</dd></div>}
      </dl>
      <p className="payout-foot">If release completes, any ETH left after rounding goes back to the owner. Token balances aren’t included here.</p>
    </> : <p className="microcopy">Assign 100% of the deposit to preview what each person could receive.</p>}
  </div>;
}

export default function TimelinePreview({ interval, grace, start, observedAt = null, source = 'draft', deposit, shares, balanced, terminal = false, stale = false, releaseVersion = CHAINS.releaseVersion, featured = false }) {
  const id = useId();
  const timingOnly = releaseVersion === 0;
  const description = {
    draft: 'Drag to try your timing. The real clock starts when you create the vault.',
    edit: timingOnly ? 'Try the new timing from your last check-in. Changes aren’t saved yet.'
      : 'Try the new timing. The real clock restarts when your changes are confirmed.',
    example: 'Try 30 days to check in, with 7 extra days if you miss it.',
    vault: terminal ? 'The plan is complete. You can still explore its schedule.'
      : stale ? 'Uses the last confirmed schedule. Drag to explore it.'
        : 'Drag to see how this schedule works. Moving the clock changes nothing on the network.',
  }[source];
  return <section className={`timeline-preview${featured ? ' timeline-preview--featured' : ''}`} aria-labelledby={id}>
    <div className="timeline-heading section-heading">
      <div><h2 id={id}>{source === 'example' ? 'Try the check-in clock' : 'Timeline preview'}</h2><p>{description}</p></div>
      <span className="timeline-label"><Icon name="timer" size={16}/> {source === 'example' ? 'Example' : 'Preview only'}</span>
    </div>
    {interval === undefined ? <p className="microcopy">Enter a valid check-in interval and grace buffer to see the timeline.</p>
      : <TimelineScrub key={`${start}/${interval}/${grace}/${timingOnly}`} {...{ interval, grace, start, timingOnly, featured }}
          observedAt={terminal ? null : observedAt} absoluteMilestones={source !== 'example'}/>}
    {!terminal && !timingOnly && deposit > 0n && (featured
      ? <Disclosure title="Estimate ETH shares" className="timeline-estimate"><PayoutPreview deposit={deposit} shares={shares} balanced={balanced}/></Disclosure>
      : <PayoutPreview deposit={deposit} shares={shares} balanced={balanced}/>)}
  </section>;
}
