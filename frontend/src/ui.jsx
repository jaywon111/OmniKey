import React, { useId, useState } from 'react';
import { parseId } from './model';

const icons = {
  arrow: <><path d="M4 12h15m-6-6 6 6-6 6"/></>,
  upRight: <path d="M6 18 18 6M7 6h11v11"/>,
  left: <path d="M20 12H5m6 6-6-6 6-6"/>,
  plus: <path d="M12 5v14M5 12h14"/>,
  close: <path d="m6 6 12 12M18 6 6 18"/>,
  check: <path d="m5 12 4 4L19 6"/>,
  wallet: <><path d="M3 7a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v2M20 15v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7"/><path d="M22 9h-6a3 3 0 1 0 0 6h6zm-6 3h.01"/></>,
  wave: <path d="M2 12h5l3-6 4 12 3-6h5"/>,
  chevron: <path d="m6 9 6 6 6-6"/>,
  lock: <><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 4v3"/></>,
  timer: <><circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2M9 2h6m-3 0v3"/></>,
  bolt: <path d="M13 2 4 14h7l-1 8 10-12h-7z"/>,
  layers: <><path d="m12 3 9 5-9 5-9-5zm-9 9 9 5 9-5M3 16l9 5 9-5"/></>,
  refresh: <><path d="M20 7v5h-5M4 17v-5h5m-4-2a7.5 7.5 0 0 1 13-4l2 2m-16 8 2 2a7.5 7.5 0 0 0 13-4"/></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></>,
  send: <path d="m21 3-6 18-4-8-8-4zm0 0L11 13"/>,
  download: <><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></>,
  info: <><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/></>,
  terminal: <><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/></>,
  ticket: <path d="M3 7h18v3a2 2 0 0 0 0 4v3H3v-3a2 2 0 1 0 0-4zm11 0v2m0 2v2m0 2v2"/>,
  eye: <><path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2"/></>,
  eyeOff: <><path d="M3 3l18 18M10 6c.7-.1 1.3-.2 2-.2 6 0 10 6.2 10 6.2s-1 1.5-2.7 3M6.3 7.3C3.6 9.1 2 12 2 12s4 6 10 6c1.1 0 2.2-.2 3.2-.5"/></>,
};

export function Icon({ name, size = 18, className = '' }) {
  return <svg aria-hidden="true" className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{icons[name]}</svg>;
}

export function Mark({ size = 32 }) {
  return <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true" className="brand-mark">
    <rect width="36" height="36" rx="7" fill="currentColor"/>
    <path d="M18 7.5 28.5 18 18 28.5 7.5 18 18 7.5Z" stroke="var(--signal-ink)" strokeWidth="1.65"/>
    <path d="M18 12.5 23.5 18 18 23.5 12.5 18 18 12.5Z" fill="var(--signal-ink)"/>
    <path d="M18 15.5v5M15.5 18h5" stroke="currentColor" strokeWidth="1.1"/>
  </svg>;
}

const polar = (radius, angle) => [255 + Math.cos(angle) * radius, 170 + Math.sin(angle) * radius];
const plotTicks = Array.from({ length: 96 }, (_, i) => {
  const angle = i * Math.PI / 48;
  return `M${polar(i % 8 === 0 ? 147 : 151, angle).join(' ')}L${polar(155, angle).join(' ')}`;
});

export function SignalPlot() {
  const id = useId();
  const point = polar(129, -Math.PI / 3);
  return <svg className="signal-plot" viewBox="0 0 470 340" fill="none" aria-hidden="true" focusable="false">
    <defs>
      <pattern id={`${id}-grid`} width="25" height="25" patternUnits="userSpaceOnUse"><path d="M25 0H0V25" stroke="var(--diagram-grid)" strokeWidth=".65"/></pattern>
      <radialGradient id={`${id}-fade`} gradientTransform="translate(255 170) scale(215)" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse"><stop stopColor="white"/><stop offset="1" stopColor="white" stopOpacity="0"/></radialGradient>
      <mask id={`${id}-field`}><path d="M0 0h470v340H0z" fill={`url(#${id}-fade)`}/></mask>
    </defs>
    <path d="M0 0h470v340H0z" fill={`url(#${id}-grid)`} mask={`url(#${id}-field)`}/>
    <g stroke="var(--diagram)" opacity=".65" strokeWidth=".8">
      <path d="M75 170h370M255 5v330" strokeDasharray="2 5"/>
      <circle cx="255" cy="170" r="168" opacity=".65"/>
      <circle cx="255" cy="170" r="129"/>
      <circle cx="255" cy="170" r="104" opacity=".55"/>
      <circle cx="255" cy="170" r="77" opacity=".55"/>
      {plotTicks.map((d, i) => <path key={i} d={d} opacity={i % 8 === 0 ? 1 : .7}/>)}
      <path d="M110 73h12m-6-6v12m279 198h12m-6-6v12M420 113h8m-4-4v8M141 276h8m-4-4v8"/>
    </g>
    <path d={`M255 41A129 129 0 0 1 ${point.join(' ')}L${polar(168, -Math.PI / 3).join(' ')}`} stroke="var(--signal)" strokeOpacity=".85"/>
    <path d={`M255 170L${point.join(' ')}`} stroke="var(--signal)" strokeOpacity=".42" strokeDasharray="2 5"/>
    <circle cx={point[0]} cy={point[1]} r="12" fill="var(--signal)" opacity=".13"/>
    <circle cx={point[0]} cy={point[1]} r="3.5" fill="var(--signal)"/>
    <path d="M255 123 302 170 255 217 208 170 255 123Z" fill="var(--surface)" stroke="var(--diagram)"/>
    <path d="M255 146 279 170 255 194 231 170 255 146Z" stroke="var(--signal)" strokeWidth="1.2"/>
    <path d="M255 160v20m-10-10h20" stroke="var(--signal)" strokeWidth="1.2"/>
    <path d="M238 245h34m-25 5h16" stroke="var(--diagram)" strokeWidth=".8"/>
  </svg>;
}

export function Button({ children, icon, trailing, variant = 'secondary', className = '', type = 'button', ...props }) {
  return <button type={type} className={`button button--${variant} ${className}`} {...props}>
    {icon && <Icon name={icon}/>}{children}{trailing && <Icon name={trailing}/>}
  </button>;
}

export function PageHeader({ title, description, action, kicker }) {
  return <header className="page-heading">
    <div>
      {kicker && <span className="page-kicker">{kicker}</span>}
      <h1 tabIndex="-1" id="page-title">{title}</h1>
      <p>{description}</p>
    </div>
    {action && <div className="page-action">{action}</div>}
  </header>;
}

export function SectionHeader({ title, children, action }) {
  return <div className="section-heading">
    <div><h2>{title}</h2>{children && <p>{children}</p>}</div>
    {action}
  </div>;
}

export function InlineMessage({ kind = 'info', children, action, className = '' }) {
  return <div className={`message message--${kind} ${className}`} role={kind === 'error' ? 'alert' : 'status'}>
    {kind === 'loading' ? <span className="spinner" aria-hidden="true"/> : <Icon name={kind === 'success' ? 'check' : 'info'} size={17}/>}
    <div>{children}</div>{action}
  </div>;
}

export function PasswordField({ label, value, onChange, note, autoComplete = 'off', ...props }) {
  const [visible, setVisible] = useState(false);
  const id = useId();
  const noteId = `${id}-note`;
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <div className="password-wrap">
      <input {...props} id={id} type={visible ? 'text' : 'password'} value={value} onChange={onChange} aria-describedby={note ? noteId : undefined} autoComplete={autoComplete} autoCapitalize="none" spellCheck="false"/>
      <button className="icon-button password-toggle" type="button" onClick={() => setVisible(!visible)} aria-label={visible ? 'Hide passphrase' : 'Show passphrase'}><Icon name={visible ? 'eyeOff' : 'eye'} size={19}/></button>
    </div>
    {note && <small id={noteId}>{note}</small>}
  </div>;
}

export function Disclosure({ icon, title, hint, children, className = '', ...props }) {
  return <details className={`disclosure ${className}`} {...props}>
    <summary>{icon && <Icon name={icon}/>}<span><strong>{title}</strong>{hint && <small>{hint}</small>}</span><Icon name="chevron" className="disclosure-chevron"/></summary>
    <div className="disclosure-body">{children}</div>
  </details>;
}

export function VaultLookup({ currentId, onOpen, heading = 'Open a vault', compact = false, children }) {
  const [value, setValue] = useState(currentId || '');
  const [error, setError] = useState('');
  const id = useId();
  return <section className={compact ? 'lookup lookup--compact' : 'lookup'} aria-label={heading}>
    <div className="lookup-heading"><Icon name="lock" size={20}/><h2>{heading}</h2></div>
    {!compact && <p>Enter the number you received when the vault was created or shared with you.</p>}
    <form onSubmit={(event) => {
      event.preventDefault();
      try { onOpen(parseId(value).toString()); setError(''); } catch (err) { setError(err.message); }
    }}>
      <label className={compact ? 'sr-only' : 'field-label'} htmlFor={id}>Vault number</label>
      <div className="lookup-input">
        <input id={id} inputMode="numeric" placeholder="e.g. 12" value={value} maxLength={78} onChange={(event) => { setValue(event.target.value); setError(''); }} aria-invalid={!!error}/>
        <Button type="submit" trailing="arrow" variant="ink">Open</Button>
      </div>
      {error && <small className="error-text" role="alert">{error}</small>}
    </form>
    {children && <div className="lookup-foot">{children}</div>}
  </section>;
}

export function Time({ seconds }) {
  const iso = new Date(seconds * 1000).toISOString();
  return <time dateTime={iso}>{iso.slice(0, 10)} · {iso.slice(11, 19)} UTC</time>;
}

export function FactList({ items, className = '' }) {
  return <dl className={`facts ${className}`}>{items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}
