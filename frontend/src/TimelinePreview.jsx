import React, { useId, useState } from 'react';
import { durationText, ethText, horizon, machineTime, payouts, percent, phaseAt } from './model';
import { Button, Icon, Time } from './ui';

function timelineMoments(timingOnly) {
  return [
    { key: 'active', label: 'Check-in window', description: 'Base saves the clock when the vault is created or edited. Checking in restarts it.' },
    { key: 'warning', label: '80% point', description: timingOnly
      ? 'This marker is 80% of the check-in window.'
      : 'On an automated plan, Lasna’s scheduler can ask Base to record an on-chain warning between this point and release eligibility. It isn’t a personal notification.' },
    { key: 'grace', label: 'Grace buffer', description: 'The check-in window has ended. This is the extra time built into the plan.' },
    { key: 'eligible', label: timingOnly ? 'Timing window ends' : 'Release eligible', description: timingOnly
      ? 'The check-in window and any grace buffer have ended.'
      : 'Once the check-in window and any grace buffer end, anyone can request release on an automated plan. That queues a payout, but funds move only if Base accepts the callback. A warning isn’t required.' },
  ];
}

function TimelineScrub({ interval, grace, start, observedAt, timingOnly }) {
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
    <div className="timeline-stage" data-phase={phase} aria-live="polite">
      <div><h3>{moment.label}</h3><p>{moment.description}</p></div>
      {observedAt !== null && picked !== null && <Button className="text-link" variant="quiet" onClick={() => setPicked(null)}>Reset to Base clock</Button>}
    </div>
    <div className="scrub-track" style={{ '--scrub-progress': `${100 * elapsed / span}%` }}>
      <div className="scrub-ticks" aria-hidden="true">{moments.filter(({ key }) => grace || key !== 'grace').map(({ key }) => <i key={key} style={{ left: `${100 * (times[key] - start) / span}%` }}/>)}</div>
      <label className="sr-only" htmlFor={id}>Preview time</label>
      <input type="range" id={id} min={0} max={span} step={1} value={elapsed} onChange={event => setPicked(Number(event.target.value))} aria-valuetext={`${moment.label}, ${durationText(elapsed, 4)} after check-in, ${machineTime(timestamp)}`}/>
    </div>
    <div className="scrub-reading timeline-readout"><Time seconds={timestamp}/><span><strong>+{durationText(elapsed, 4)}</strong> since check-in</span></div>
    <div className="milestones" role="group" aria-label="Jump to a point on the timeline">
      {moments.map(({ key, label }, index) => <button key={key} type="button" aria-pressed={key === phase} disabled={key === 'grace' && grace === 0} onClick={() => setPicked(times[key] - start)}>
        <span className="milestone-num">0{index + 1}</span><strong>{label}</strong>{key === 'grace' && grace === 0 ? <small>No buffer set</small> : <Time seconds={times[key]}/>}
      </button>)}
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

export default function TimelinePreview({ interval, grace, start, observedAt = null, source = 'draft', deposit, shares, balanced, terminal = false, stale = false, releaseVersion }) {
  const id = useId();
  const timingOnly = releaseVersion === 0;
  const description = {
    draft: 'Base starts the real clock when you create the vault. Drag to explore an example using this draft’s timing.',
    edit: 'See how the new timing would work from the last check-in. Changes aren’t saved yet.',
    example: 'Try an example with 30 days to check in and a 7-day grace buffer.',
    vault: terminal ? 'This plan is complete. Explore its saved timing, not past warnings or payouts.'
      : stale ? 'Uses the last confirmed Base read. Drag to explore the saved timing.'
        : 'Uses the timing saved on Base. Drag to explore; this does not show live warnings or payouts.',
  }[source];
  return <section className="timeline-preview" aria-labelledby={id}>
    <div className="timeline-heading section-heading">
      <div><h2 id={id}>Timeline Preview</h2><p>{description}</p></div>
      <span className="timeline-label"><Icon name="timer" size={15}/> Simulation only</span>
    </div>
    {interval === undefined ? <p className="microcopy">Enter a valid check-in interval and grace buffer to see the timeline.</p>
      : <TimelineScrub key={`${start}/${interval}/${grace}/${timingOnly}`} {...{ interval, grace, start, timingOnly }} observedAt={terminal ? null : observedAt}/>}
    {!terminal && !timingOnly && <PayoutPreview deposit={deposit} shares={shares} balanced={balanced}/>}
  </section>;
}
