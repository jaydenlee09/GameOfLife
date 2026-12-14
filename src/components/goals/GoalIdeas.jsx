import React, { useState } from 'react';
import { CalendarDays, Lightbulb, Plus, Repeat, Tag } from 'lucide-react';
import DeadlineChips from './DeadlineChips';
import { GoalRepeatChip, GoalTagChip } from './GoalChips';
import { goalDateKey } from '../../utils/goalUtils';
import { ideaDetail } from '../../utils/goalIdeas';
import './GoalIdeas.css';

const SOURCE_ICON = { tag: Tag, event: CalendarDays, repeat: Repeat };

/** One idea: add it as it is, change it first, or put it away for a month. */
function IdeaCard({ idea, api }) {
  const [draft, setDraft] = useState(null);
  const Icon = SOURCE_ICON[idea.source] || Lightbulb;
  const set = (fields) => setDraft((d) => ({ ...d, ...fields }));
  const fieldsOf = ({ title, tag, weeklyTarget, deadline }) => ({ title, tag, weeklyTarget, deadline });

  if (draft) {
    const submit = (e) => {
      e.preventDefault();
      if (draft.title.trim()) api.onAdd(idea, { ...draft, title: draft.title.trim() });
    };
    return (
      <li className="gi-card">
        <form className="gi-edit" onSubmit={submit}>
          <input className="gi-input" value={draft.title} onChange={(e) => set({ title: e.target.value })} aria-label="Goal" autoFocus />
          <div className="gp-chips">
            <GoalTagChip {...api.tagProps} value={draft.tag} onChange={(tag) => set({ tag })} />
            <GoalRepeatChip value={draft.weeklyTarget} onChange={(weeklyTarget) => set({ weeklyTarget })} />
            <DeadlineChips value={draft.deadline} onChange={(deadline) => set({ deadline })} now={api.now} />
          </div>
          <div className="gi-actions">
            <button type="submit" className="gi-btn gi-btn--add" disabled={!draft.title.trim()}><Plus size={14} /> Add goal</button>
            <button type="button" className="gi-btn" onClick={() => setDraft(null)}>Cancel</button>
          </div>
        </form>
      </li>
    );
  }

  const detail = ideaDetail(idea, goalDateKey(api.now));
  return (
    <li className="gi-card">
      <div className="gi-main">
        <span className="gi-title"><Icon size={14} aria-hidden="true" /> {idea.title}</span>
        <span className="gi-why">{detail && <strong>{detail}. </strong>}{idea.why}</span>
      </div>
      <div className="gi-actions">
        <button type="button" className="gi-btn gi-btn--add" onClick={() => api.onAdd(idea, fieldsOf(idea))}><Plus size={14} /> Add</button>
        <button type="button" className="gi-btn" onClick={() => setDraft(fieldsOf(idea))}>Edit</button>
        <button type="button" className="gi-btn gi-btn--quiet" onClick={() => api.onDismiss(idea)}>Not now</button>
      </div>
    </li>
  );
}

/** Goals you could start, from what you already do. `api` = { ideas, onAdd, onDismiss, tagProps, now }. */
export default function GoalIdeas({ api, limit }) {
  const ideas = (api?.ideas || []).slice(0, limit);
  if (!ideas.length) return null;
  return <ul className="gi-list">{ideas.map((i) => <IdeaCard key={i.id} idea={i} api={api} />)}</ul>;
}
