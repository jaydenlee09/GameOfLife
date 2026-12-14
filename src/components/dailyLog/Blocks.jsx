import React from 'react';

// The card and the answer buttons every Daily Log step is built from.

export const Block = ({ Icon, title, hint, children, className = '', area }) => (
  <section className={`cd-block ${area ? `cd-a-${area} ` : ''}${className}`}>
    {title && (
      <header className="cd-block-head">
        <h3 className="cd-block-title">{Icon && <Icon size={16} />} {title}</h3>
        {hint && <span className="cd-block-hint">{hint}</span>}
      </header>
    )}
    {children}
  </section>
);

export const Segmented = ({ options, value, onChange, label }) => (
  <div className="cd-seg" role="radiogroup" aria-label={label}>
    {options.map(o => (
      <button
        key={o.value}
        type="button"
        role="radio"
        aria-checked={value === o.value}
        className={`cd-seg-btn cd-seg-btn--${o.tone || 'neutral'}${value === o.value ? ' active' : ''}`}
        onClick={() => onChange(o.value)}
      >
        {o.label}
      </button>
    ))}
  </div>
);
