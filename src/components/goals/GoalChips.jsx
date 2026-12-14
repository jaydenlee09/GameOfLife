import React, { useState } from 'react';
import { ChevronDown, Repeat, Tag } from 'lucide-react';
import { goalForTag, weeklyLabel } from '../../utils/goalUtils';
import { cleanTagName, tagKey, TAG_MAX_LEN } from '../../utils/taskTags';

const NEW_TAG = '__new__';

/** A chip that is a native select underneath, so phones get their own picker. */
const SelectChip = ({ text, on, label, value, onChange, children, ...props }) => {
  const { Icon } = props;
  return (
  <label className={`gp-chip gp-chip--pick${on ? ' gp-chip--on' : ''}`}>
    <Icon size={12} aria-hidden="true" /> <span className="gp-chip-clip">{text}</span> <ChevronDown size={11} aria-hidden="true" />
    <select className="gp-chip-date" value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>{children}</select>
  </label>
  );
};

/**
 * Which task tag feeds the goal. A tag another open goal already uses can't be
 * picked (one goal per tag), and "New tag…" makes a narrower one on the spot.
 */
export function GoalTagChip({ value, onChange, tags = [], goals = [], ownId = null, onCreateTag }) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const ownerOf = (tag) => {
    const owner = goalForTag(goals, tag);
    return owner && owner.id !== ownId ? owner : null;
  };
  const clean = cleanTagName(name);
  const taken = clean ? ownerOf(clean) : null;

  const create = () => {
    if (taken) return;
    if (clean) onChange(onCreateTag?.(clean) || clean);
    setCreating(false);
    setName('');
  };

  if (creating) {
    return (
      <span className="gp-tag-new">
        <input
          className="gp-tag-input"
          value={name}
          autoFocus
          maxLength={TAG_MAX_LEN}
          placeholder="New tag, e.g. Math"
          aria-label="New tag name"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); create(); }
            if (e.key === 'Escape') { e.stopPropagation(); setCreating(false); setName(''); }
          }}
        />
        <button type="button" className="gp-chip" onClick={create} disabled={!!taken}>{clean ? 'Use' : 'Cancel'}</button>
        {taken && <span className="gp-tag-taken">Used by “{taken.title}”</span>}
      </span>
    );
  }

  const listed = !value || tags.some((t) => tagKey(t.name) === tagKey(value)) ? tags : [...tags, { name: value }];
  return (
    <SelectChip Icon={Tag} text={value || 'Tag'} on={!!value} label="Tag whose tasks count toward this goal" value={value || ''}
      onChange={(v) => (v === NEW_TAG ? setCreating(true) : onChange(v || null))}>
      <option value="">No tag</option>
      {listed.map((t) => {
        const owner = ownerOf(t.name);
        return <option key={t.name} value={t.name} disabled={!!owner}>{owner ? `${t.name} (used by ${owner.title})` : t.name}</option>;
      })}
      <option value={NEW_TAG}>New tag…</option>
    </SelectChip>
  );
}

/** Reached once, or kept a number of days every week. */
export function GoalRepeatChip({ value, onChange }) {
  return (
    <SelectChip Icon={Repeat} text={value ? weeklyLabel(value) : 'Once'} on={!!value} label="How often" value={String(value || 0)}
      onChange={(v) => onChange(Number(v) || null)}>
      <option value="0">Reach it once</option>
      {[1, 2, 3, 4, 5, 6, 7].map((n) => <option key={n} value={String(n)}>{weeklyLabel(n)}</option>)}
    </SelectChip>
  );
}
