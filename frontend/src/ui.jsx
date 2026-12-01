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
  search: <><circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 5 5"/></>,
  vault: <><rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="12" cy="12" r="3"/><path d="M12 9v1m0 4v1m-3-3h1m4 0h1"/></>,
  receipt: <><path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6m-6 4h6"/></>,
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

/** The pending label stays on the control that initiated the signed action. */
export const WalletProgress = React.createContext(/** @type {{action?:string, hash?:string}|null} */ (null));

/** @param {React.ButtonHTMLAttributes<HTMLButtonElement> & {icon?:string, trailing?:string, txAction?:string, variant?:string}} props */
export function Button({ children, icon, trailing, txAction, variant = 'secondary', className = '', type = 'button', ...props }) {
  const progress = React.useContext(WalletProgress);
  const pending = Boolean(txAction && progress?.action === txAction);
  return <button type={type} className={`button button--${variant} ${className}`} aria-busy={pending || undefined} {...props}>
    {pending ? <><span className="spinner" aria-hidden="true"/>{progress.hash ? 'Confirming on Base…' : 'Check your wallet…'}</> : <>{icon && <Icon name={icon}/>}{children}{trailing && <Icon name={trailing}/>}</>}
  </button>;
}

/** @param {{title:string, description?:string, action?:React.ReactNode, children?:React.ReactNode, className?:string, enter?:boolean}} props */
export function PageHeader({ title, description, action, children, className = '', enter = false }) {
  return <header className={`page-heading ${className}`} data-enter={enter ? '' : undefined}>
    <div className="page-heading-copy">
      <h1 tabIndex={-1} id="page-title">{title}</h1>
      {description && <p className="page-description">{description}</p>}
      {children}
    </div>
    {action && <div className="page-action">{action}</div>}
  </header>;
}

/** @param {{title:string, children?:React.ReactNode, action?:React.ReactNode, step?:string}} props */
export function SectionHeader({ title, children, action, step }) {
  return <div className="section-heading">
    {step && <span className="section-index" aria-hidden="true">{step}</span>}
    <div><h2>{title}</h2>{children && <p>{children}</p>}</div>
    {action}
  </div>;
}

/** @param {{kind?:string, children:React.ReactNode, action?:React.ReactNode, className?:string}} props */
export function InlineMessage({ kind = 'info', children, action, className = '' }) {
  return <div className={`message message--${kind} ${className}`} role={kind === 'error' ? 'alert' : 'status'}>
    {kind === 'loading' ? <span className="spinner" aria-hidden="true"/> : <Icon name={kind === 'success' ? 'check' : 'info'} size={17}/>}
    <div>{children}</div>{action}
  </div>;
}

/** @param {React.InputHTMLAttributes<HTMLInputElement> & {label:string, note?:React.ReactNode}} props */
export function PassphraseField({ label, value, onChange, note, ...props }) {
  const id = useId();
  const noteId = `${id}-note`;
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <input {...props} id={id} type="text" value={value} onChange={onChange} aria-describedby={note ? noteId : undefined}
      autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}/>
    {note && <small id={noteId}>{note}</small>}
  </div>;
}

/** @param {React.DetailsHTMLAttributes<HTMLDetailsElement> & {title:string, icon?:string, hint?:string}} props */
export function Disclosure({ icon, title, hint, children, className = '', ...props }) {
  return <details className={`disclosure ${className}`} {...props}>
    <summary>{icon && <Icon name={icon}/>}<span><strong>{title}</strong>{hint && <small>{hint}</small>}</span><Icon name="chevron" className="disclosure-chevron"/></summary>
    <div className="disclosure-body">{children}</div>
  </details>;
}

/** @param {{currentId?:string, onOpen:(id:string)=>void, heading?:string, description?:string, compact?:boolean, children?:React.ReactNode}} props */
export function VaultLookup({ currentId, onOpen, heading = 'Open a vault', description = 'Use the number from your vault or the link someone shared with you.', compact = false, children }) {
  const [value, setValue] = useState(currentId || '');
  const [error, setError] = useState('');
  const id = useId();
  return <section className={compact ? 'lookup lookup--compact' : 'lookup'} aria-label={heading}>
    <div className="lookup-heading"><h2>{heading}</h2></div>
    {!compact && description && <p>{description}</p>}
    <form onSubmit={(event) => {
      event.preventDefault();
      try { onOpen(parseId(value).toString()); setError(''); } catch (err) { setError(err.message); }
    }}>
      <label className="field-label" htmlFor={id}>Vault number</label>
      <div className="lookup-input">
        <input id={id} inputMode="numeric" placeholder="e.g. 12" value={value} maxLength={78} onChange={(event) => { setValue(event.target.value); setError(''); }} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}/>
        <Button type="submit" icon="search" variant="secondary">{compact ? 'Open' : 'Open vault'}</Button>
      </div>
      {error && <small id={`${id}-error`} className="error-text" role="alert">{error}</small>}
    </form>
    {children && <div className="lookup-foot">{children}</div>}
  </section>;
}

const localTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function Time({ seconds, local = false, clock = false }) {
  const date = new Date(seconds * 1000);
  const iso = date.toISOString();
  const exact = `${iso.slice(0, 10)} · ${iso.slice(11, 19)} UTC`;
  return <time dateTime={iso} title={local || clock ? exact : undefined}>{clock ? `${iso.slice(11, 19)} UTC` : local ? localTimeFormat.format(date) : exact}</time>;
}

export function FactList({ items, className = '' }) {
  return <dl className={`facts ${className}`}>{items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}
