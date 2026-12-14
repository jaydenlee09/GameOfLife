import React, { useState } from 'react';
import { Check, LoaderCircle, Pencil, Sparkles, Trophy } from 'lucide-react';
import { Segmented } from '../dailyLog/Blocks';
import GoalEditModal from './GoalEditModal';
import { applyGoalEdit, toggleGoalCompleted } from '../../utils/goalUtils';
import { applyCoachChange, changeLabel } from '../../utils/goalCoach';
import { getCheckWeek, goalsToCheck, isUnanswered, setWeekCheck, weekLine } from '../../utils/goalWeek';
import './GoalWeekCheck.css';

const OPTIONS = [
  { value: 'keep', label: 'Keep', tone: 'success' },
  { value: 'change', label: 'Change', tone: 'warning' },
  { value: 'drop', label: 'Drop', tone: 'neutral' },
];

/** "Change": edit it yourself, call it finished, or let My Assistant suggest what to adjust. */
function ChangePanel({ goal, week, api }) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState(null);
  const coach = goal.weekCheck?.coach;

  const ask = async () => {
    setAsking(true);
    setError(null);
    const res = await api.recalibrate(goal.id);
    setAsking(false);
    if (!res.ok) { setError(res.error); return; }
    const [entry] = res.recalibration.goals;
    api.updateGoal(goal.id, (g) => setWeekCheck(g, week, { coach: { verdict: entry.verdict, changes: entry.changes, applied: {} } }));
  };
  const apply = (change) => {
    const { task } = applyCoachChange(goal, change);
    if (task) api.addTask(task);
    api.updateGoal(goal.id, (g) => {
      const changed = applyCoachChange(g, change).goal || g;
      return setWeekCheck(changed, week, { coach: { ...g.weekCheck.coach, applied: { ...g.weekCheck.coach?.applied, [change.id]: true } } });
    });
  };

  return (
    <div className="gw-change">
      <div className="gw-change-actions">
        <button type="button" className="cd-chip" onClick={() => setEditing(true)}><Pencil size={13} /> Edit it</button>
        {api.recalibrate && !coach && (
          <button type="button" className="cd-chip" onClick={ask} disabled={asking}>
            {asking ? <LoaderCircle size={13} className="log-review-spin" /> : <Sparkles size={13} />} {asking ? 'Looking at your week…' : 'Suggest changes'}
          </button>
        )}
        <button type="button" className="cd-chip" onClick={() => api.saveGoal(toggleGoalCompleted(goal).goal)}><Trophy size={13} /> I finished it</button>
      </div>
      {error && <p className="gw-error" role="alert">{error}</p>}
      {coach && (
        <div className="gw-coach">
          <p className="gw-verdict"><Sparkles size={13} /> {coach.verdict || 'Keep going as planned.'}</p>
          {coach.changes.map((change) => (
            <div key={change.id} className="gw-suggestion">
              <span className="gw-suggestion-text">{changeLabel(change)}{change.reason && <small>{change.reason}</small>}</span>
              {coach.applied?.[change.id]
                ? <span className="gw-applied"><Check size={13} /> Applied</span>
                : <button type="button" className="cd-chip" onClick={() => apply(change)}>Apply</button>}
            </div>
          ))}
          {!coach.changes.length && <p className="gw-none">No changes needed.</p>}
        </div>
      )}
      {editing && (
        <GoalEditModal
          goal={goal}
          now={new Date()}
          tagProps={api.tagProps}
          onClose={() => setEditing(false)}
          onSave={(fields) => { api.updateGoal(goal.id, (g) => applyGoalEdit(g, fields)); setEditing(false); }}
        />
      )}
    </div>
  );
}

/**
 * Keep, Change or Drop for each open goal. Renders nothing when there's nothing to
 * ask. `api` = { saveGoal, updateGoal, dropGoal, addTask, recalibrate, tagProps }.
 * `week` defaults to the one due today (Sunday and Monday).
 */
export default function GoalWeekCheck({ goals, goalData, now, api, week = getCheckWeek(now), children }) {
  const due = api ? goalsToCheck(goals, week, now) : [];
  if (!due.length) return null;

  const answer = (goal, verdict) => {
    if (verdict === 'drop') api.dropGoal(goal);
    else api.updateGoal(goal.id, (g) => setWeekCheck(g, week, { verdict }));
  };

  const list = (
    <div className="gw-list">
      {due.map((g) => {
        const line = weekLine(g, goalData, week, now);
        const verdict = isUnanswered(g, week) ? null : g.weekCheck.verdict;
        return (
          <div key={g.id} className="gw-goal">
            <div className="gw-row">
              <span className="gw-main">
                <span className="gw-title">{g.title}</span>
                <span className={`gw-line${line.good ? ' is-good' : ''}`}>{line.text}</span>
              </span>
              <Segmented label={`${g.title}: keep, change or drop?`} value={verdict} options={OPTIONS} onChange={(v) => answer(g, v)} />
            </div>
            {verdict === 'change' && <ChangePanel goal={g} week={week} api={api} />}
          </div>
        );
      })}
    </div>
  );
  return children ? children(list) : list;
}
