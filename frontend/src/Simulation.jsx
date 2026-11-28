import React, { useId, useState } from 'react';
import { TimingFields } from './Setup';
import { BPS, QUICK_TIMING, STANDARD_TIMING, durationText, ethText, horizon, parseEth, parsePercent, payouts, percent, phaseAt, validateTiming } from './model';
import { Button, Disclosure, Icon, InlineMessage, SectionHeader, Time } from './ui';

const moments = [
  { key: 'active', label: 'Active', description: 'The clock starts at the last check-in. It’s too soon to request release.' },
  { key: 'warning', label: '80% warning', description: 'The timer has crossed the warning threshold. This preview is not a reminder or a recorded warning.' },
  { key: 'grace', label: 'Grace window', description: 'The check-in is due. The grace buffer gives the owner extra time before anyone can ask for release.' },
  { key: 'eligible', label: 'Settlement eligible', description: 'Anyone could ask for release now. Funds would move only if an authorized callback completed.' },
];

export default function Simulation({ vault, load }) {
  const id = useId();
  const [mode, setMode] = useState('example');
  const [sampleStart] = useState(() => Math.floor(Date.now() / 1000));
  const [timing, setTiming] = useState({ ...STANDARD_TIMING });
  const [deposit, setDeposit] = useState('1.25');
  const [split, setSplit] = useState('60');
  const [offset, setOffset] = useState(0);
  const liveInput = mode === 'snapshot' && !!vault;
  let timeValues = { interval: vault?.intervalSeconds, grace: vault?.graceSeconds }, timingError = '';
  if (!liveInput) {
    try { timeValues = validateTiming(timing); } catch (err) { timingError = err.message; timeValues = validateTiming(STANDARD_TIMING); }
  }
  const start = liveInput ? vault.lastActiveAt : sampleStart;
  const times = horizon(start, timeValues.interval, timeValues.grace);
  const span = times.eligible - start;
  const elapsed = Math.min(offset, span);
  const timestamp = start + elapsed;
  const phase = phaseAt(times, timestamp);
  const moment = moments.find(m => m.key === phase);
  const pct = (100 * elapsed) / span;
  const firstShare = parsePercent(split);
  const shares = liveInput ? vault.beneficiaries.map(b => b.shareBps) : [firstShare, BPS - firstShare];
  let preview, total, payoutError;
  try {
    total = liveInput ? vault.ethEscrowed : parseEth(deposit);
    if (!liveInput && (!firstShare || firstShare >= BPS)) throw new Error('Give person 1 a share greater than 0% and below 100%.');
    preview = payouts(total, shares);
  } catch (err) { payoutError = err.message; }

  function selectMode(value) { setMode(value); setOffset(0); }

  return <div className="sim-content">
    <div className="simulation-toolbar">
      <div><span className="sim-flag"><Icon name="layers" size={16}/> Client-side simulation</span>
        <p>{liveInput ? <>{load.kind === 'error' ? 'Last saved read of vault' : 'Read-only snapshot of vault'} <span className="break-anywhere">#{String(vault.id)}</span>. Moving the scrubber cannot change it.</> : 'An example you can change without sending a transaction.'}</p></div>
      {vault && <div className="segmented" role="group" aria-label="Simulation inputs"><button type="button" aria-pressed={!liveInput} onClick={() => selectMode('example')}>Example</button><button type="button" aria-pressed={liveInput} onClick={() => selectMode('snapshot')}>Use vault data</button></div>}
    </div>

    {load.kind === 'error' && !vault && <InlineMessage>Vault data couldn’t be loaded. You can still try the example below.</InlineMessage>}
    {load.kind === 'missing' && <InlineMessage>No vault was found with that number. The example below is independent of the network.</InlineMessage>}
    <div className="sim-grid">
      <div className="sim-main">
        <section className="scrub-panel" aria-labelledby={`${id}-timeline`}>
          <div className="scrub-top"><h2 id={`${id}-timeline`}>Time Horizon Scrub</h2><Icon name="timer" size={21}/></div>
          <div className="scrub-now" data-phase={phase} aria-live="polite"><h3>{moment.label}</h3><p>{moment.description}</p></div>
          <div className="scrub-input">
            <label htmlFor={`${id}-scrub`} className="sr-only">Simulated time</label>
            <div className="scrub-track" style={{ '--scrub-progress': `${pct}%` }}>
              <div className="scrub-ticks" aria-hidden="true">{moments.map(({ key }) => <i key={key} style={{ left: `${100 * (times[key] - start) / span}%` }}/>)}</div>
              <input type="range" id={`${id}-scrub`} min={0} max={span} step={1} value={elapsed} onChange={e => setOffset(Number(e.target.value))} aria-valuetext={`${moment.label}, ${new Date(timestamp * 1000).toISOString()}`}/>
            </div>
            <div className="scrub-reading"><Time seconds={timestamp}/><span>Elapsed <strong>+{durationText(elapsed, 4)}</strong></span></div>
          </div>
          <div className="milestones" role="group" aria-label="Jump to a milestone">
            {moments.map(({ key, label }, index) => <button type="button" key={key} aria-pressed={key === phase} disabled={key === 'grace' && !timeValues.grace} onClick={() => setOffset(times[key] - start)}>
              <span className="milestone-num">0{index + 1}</span><strong>{label}</strong>{key === 'grace' && !timeValues.grace ? <small>No grace buffer</small> : <Time seconds={times[key]}/>}
            </button>)}
          </div>
        </section>
        {!liveInput && <Disclosure title="Change example timing" icon="timer" className="disclosure--compact">
          <TimingFields timing={timing} onChange={config => { setTiming(config); setOffset(0); }}/>
          <div className="button-row"><Button icon="bolt" onClick={() => { setTiming({ ...QUICK_TIMING }); setOffset(0); }}>Use 60s / 30s</Button><Button variant="quiet" onClick={() => { setTiming({ ...STANDARD_TIMING }); setOffset(0); }}>Reset timing</Button></div>
          {timingError && <InlineMessage kind="error">{timingError} Showing standard timing for now.</InlineMessage>}
        </Disclosure>}
      </div>

      <section className="payout-panel" aria-label="Estimated ETH payout">
        <SectionHeader title="Payout preview">{liveInput ? 'Uses the ETH balance in the vault snapshot. This is not a receipt.' : 'See how ETH would be split if release completed.'}</SectionHeader>
        {!liveInput ? <div className="payout-controls">
          <div className="field"><label htmlFor={`${id}-sample-eth`}>Example deposit</label><div className="input-suffix"><input id={`${id}-sample-eth`} value={deposit} onChange={e => setDeposit(e.target.value)} inputMode="decimal" maxLength={79}/><span>ETH</span></div></div>
          <div className="field"><label htmlFor={`${id}-sample-split`}>Person 1’s share</label><div className="input-suffix"><input id={`${id}-sample-split`} value={split} onChange={e => setSplit(e.target.value)} inputMode="decimal" maxLength={6}/><span>%</span></div></div>
        </div> : <div className="payout-balance">{ethText(total)} <small>ETH set aside</small></div>}
        {payoutError && <InlineMessage kind="error">{payoutError}</InlineMessage>}
        {preview && <dl className="payout-rows">{shares.map((bps, i) => <div key={i}><dt>Person {i + 1} <span>{percent(bps)}</span></dt><dd>{ethText(preview.amounts[i])} ETH</dd></div>)}
          {preview.remainder > 0n && <div><dt>Owner’s remainder</dt><dd>{ethText(preview.remainder)} ETH</dd></div>}
        </dl>}
        <div className="payout-foot"><Icon name="info" size={17}/><p>ETH shares round down to the smallest unit; any remainder would go to the owner. This preview doesn’t model token payouts or callback success.</p></div>
      </section>
    </div>
  </div>;
}
