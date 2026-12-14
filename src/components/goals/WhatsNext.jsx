import React, { useEffect, useState } from 'react';
import { Plus, Trophy, X } from 'lucide-react';
import GoalIdeas from './GoalIdeas';
import { readGoalTitle } from '../../utils/goalUtils';

/** Asked the moment a goal is done, so the spot it leaves doesn't stay empty. */
export default function WhatsNext({ goal, api, freeTags, onClose }) {
  const [title, setTitle] = useState('');
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const add = (fields, idea = null) => { api.onAdd(idea, fields); onClose(); };
  const submit = (e) => {
    e.preventDefault();
    const text = title.trim();
    if (text) add({ title: text, deadline: null, ...readGoalTitle(text, freeTags) });
  };

  return (
    <div className="cal-modal-overlay" onClick={onClose}>
      <div className="cal-modal gn-modal" role="dialog" aria-modal="true" aria-label="What's next?" onClick={(e) => e.stopPropagation()}>
        <div className="cal-modal-header">
          <h3><Trophy size={16} /> Goal done. What’s next?</h3>
          <button type="button" className="cal-modal-close" onClick={onClose} aria-label="Close"><X size={14} strokeWidth={3} /></button>
        </div>
        <div className="cal-modal-body gn-body">
          <p className="gn-lead">You finished <strong>{goal.title}</strong>. Pick the next one while you’re moving.</p>
          <GoalIdeas api={{ ...api, onAdd: (idea, fields) => add(fields, idea) }} />
          <form className="gn-own" onSubmit={submit}>
            <input className="gi-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={api.ideas.length ? 'Or write your own…' : 'Write your next goal…'} aria-label="Next goal" />
            <button type="submit" className="gi-btn gi-btn--add" disabled={!title.trim()}><Plus size={14} /> Add</button>
          </form>
        </div>
        <div className="cal-modal-footer">
          <button type="button" className="cal-btn cal-btn--ghost" onClick={onClose}>Later</button>
        </div>
      </div>
    </div>
  );
}
