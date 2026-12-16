import React from 'react';
import { Minus, ShieldAlert, Target } from 'lucide-react';
import { BLOCKERS, NO_BLOCKER, toggleBlocker } from '../../utils/blockers';
import { composeIfThen } from '../../utils/closeDay';
import { Block } from './Blocks';

const OPTIONS = [...BLOCKERS, { id: NO_BLOCKER, label: 'Nothing, good day' }];

/**
 * "What got in the way?" — today's slips, the causes to tap, and a plan for the one
 * that keeps coming back.
 */
const BlockerCheck = ({ blockers, onChange, slips, top, onUseForTomorrow, commitmentLocked }) => {
  const ids = blockers?.ids || [];
  const plan = top && composeIfThen(top.cue, top.action);
  return (
    <Block Icon={ShieldAlert} title="What got in the way?" hint="Tap any" area="blockers">
      {slips.length > 0 && (
        <>
          <p className="cd-question">Didn’t fully happen today:</p>
          <ul className="cd-slips">
            {slips.map(s => <li key={s}><Minus size={13} /> {s}</li>)}
          </ul>
        </>
      )}
      <div className="cd-emotions">
        {OPTIONS.map(({ id, label }) => {
          const selected = ids.includes(id);
          return (
            <button
              key={id}
              type="button"
              className={`cd-emotion${selected ? ' selected' : ''}`}
              style={selected ? { '--chip-color': id === NO_BLOCKER ? 'var(--success)' : 'var(--accent)' } : undefined}
              onClick={() => onChange(toggleBlocker(blockers, id))}
              aria-pressed={selected}
            >
              {label}
            </button>
          );
        })}
      </div>
      {(top || blockers?.note) && (
        <input
          type="text"
          className="cd-input cd-blocker-note"
          value={blockers?.note || ''}
          placeholder="What happened? (optional)"
          aria-label="What happened?"
          onChange={e => onChange({ ids, note: e.target.value })}
        />
      )}
      {top && (
        <div className="cd-blocker-plan">
          <p className="cd-question">
            {top.count > 1 ? `${top.label}: ${top.count} of your last ${top.nights} nights. Plan for it:` : 'Plan for it tomorrow:'}
          </p>
          <p className="cd-quote cd-quote--small">{plan}.</p>
          <button
            type="button"
            className="cd-btn cd-btn--small"
            onClick={() => onUseForTomorrow(plan)}
            disabled={commitmentLocked}
            title={commitmentLocked ? 'Tomorrow’s commitment is already locked' : undefined}
          >
            <Target size={13} /> Use for tomorrow
          </button>
        </div>
      )}
    </Block>
  );
};

export default BlockerCheck;
