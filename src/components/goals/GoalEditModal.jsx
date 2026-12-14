import React, { useState } from 'react';
import { X } from 'lucide-react';
import DeadlineChips from './DeadlineChips';
import { GoalRepeatChip, GoalTagChip } from './GoalChips';
import '../GoalsPage.css';

/** Everything about a goal in one form. `onSave` gets the fields applyGoalEdit takes. */
export default function GoalEditModal({ goal, now, onClose, onSave, tagProps }) {
  const [tag, setTag] = useState(goal.tag || null);
  const [weeklyTarget, setWeeklyTarget] = useState(goal.weeklyTarget || null);
  const [showMore, setShowMore] = useState(goal.targetValue != null || !!(goal.obstacle?.trim() || goal.ifThenPlan?.trim() || goal.notes?.trim()));
  const [title, setTitle] = useState(goal.title || '');
  const [deadline, setDeadline] = useState(goal.deadline || null);
  const [trackNumeric, setTrackNumeric] = useState(goal.targetValue != null);
  const [targetValue, setTargetValue] = useState(goal.targetValue ?? '');
  const [unit, setUnit] = useState(goal.unit || '');
  const [showWoop, setShowWoop] = useState(!!(goal.obstacle?.trim() || goal.ifThenPlan?.trim()));
  const [obstacle, setObstacle] = useState(goal.obstacle || '');
  const [ifThenPlan, setIfThenPlan] = useState(goal.ifThenPlan || '');
  const [notes, setNotes] = useState(goal.notes || '');

  const submit = (e) => {
    e.preventDefault();
    if (!title.trim()) return;
    onSave({
      title: title.trim(),
      deadline,
      tag,
      weeklyTarget,
      targetValue: !weeklyTarget && trackNumeric && targetValue !== '' && Number(targetValue) > 0 ? Number(targetValue) : null,
      unit: !weeklyTarget && trackNumeric ? unit.trim() : '',
      obstacle: obstacle.trim(),
      ifThenPlan: ifThenPlan.trim(),
      notes,
    });
  };

  return (
    <div className="gp-modal-overlay" onClick={onClose}>
      <div className="gp-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Edit goal">
        <div className="gp-modal-header">
          <h2 className="gp-modal-title">Edit goal</h2>
          <button type="button" className="gp-modal-close" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <form onSubmit={submit} className="gp-modal-form">
          <label className="gp-field-group">
            <span className="gp-label">Goal</span>
            <input className="gp-text-input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
          </label>

          <div className="gp-field-group">
            <span className="gp-label">Deadline</span>
            <DeadlineChips value={deadline} onChange={setDeadline} now={now} />
          </div>

          <div className="gp-field-group">
            <span className="gp-label">Tag and rhythm <span className="gp-label-hint">(tasks with the tag count toward it)</span></span>
            <div className="gp-chips">
              <GoalTagChip {...tagProps} ownId={goal.id} value={tag} onChange={setTag} />
              <GoalRepeatChip value={weeklyTarget} onChange={setWeeklyTarget} />
            </div>
          </div>

          <button type="button" className="gp-woop-toggle" onClick={() => setShowMore((v) => !v)} aria-expanded={showMore}>
            {showMore ? '− Less' : '+ More'} <span className="gp-label-hint">(number, obstacle plan, notes)</span>
          </button>

          {showMore && <>
          {!weeklyTarget && <div className="gp-field-group">
            <label className="gp-field-checkbox-label">
              <input type="checkbox" checked={trackNumeric} onChange={(e) => setTrackNumeric(e.target.checked)} />
              Track a number <span className="gp-label-hint">(e.g. run 50 miles)</span>
            </label>
            {trackNumeric && (
              <div className="gp-numeric-inputs">
                <input type="number" min="1" className="gp-text-input gp-numeric-target-input" value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)} placeholder="Target" />
                <input type="text" className="gp-text-input" value={unit}
                  onChange={(e) => setUnit(e.target.value)} placeholder="Unit (miles, books…)" />
              </div>
            )}
          </div>}

          <div className="gp-field-group">
            <button type="button" className="gp-woop-toggle" onClick={() => setShowWoop((v) => !v)}>
              {showWoop ? '− Hide' : '+ Add'} obstacle plan <span className="gp-label-hint">(if-then plans boost follow-through)</span>
            </button>
            {showWoop && (
              <>
                <label className="gp-field-group">
                  <span className="gp-label">Biggest obstacle</span>
                  <textarea className="gp-textarea" rows={2} value={obstacle} onChange={(e) => setObstacle(e.target.value)}
                    placeholder="What's most likely to get in the way?" />
                </label>
                <label className="gp-field-group">
                  <span className="gp-label">If that happens, I will…</span>
                  <textarea className="gp-textarea" rows={2} value={ifThenPlan} onChange={(e) => setIfThenPlan(e.target.value)}
                    placeholder="If [obstacle happens], then I will…" />
                </label>
              </>
            )}
          </div>

          <label className="gp-field-group">
            <span className="gp-label">Notes <span className="gp-label-hint">(optional)</span></span>
            <textarea className="gp-textarea" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
          </>}

          <button type="submit" className="gp-submit-btn" disabled={!title.trim()}>Save</button>
        </form>
      </div>
    </div>
  );
}
