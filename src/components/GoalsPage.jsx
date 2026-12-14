import React, { useEffect, useMemo, useRef, useState } from 'react';
import './GoalsPage.css';
import {
  X, Pin, Pencil, Flame, Plus, ArrowUp, ChevronDown, Check, Play, Trash2,
  ListChecks, Timer, CalendarCheck, Flag, CircleCheck, CalendarPlus, Sparkles, Loader2, LifeBuoy,
} from 'lucide-react';
import NorthStarCard from './NorthStarCard';
import DeadlineChips from './goals/DeadlineChips';
import GoalDraftSheet from './goals/GoalDraftSheet';
import GoalIdeas from './goals/GoalIdeas';
import { GoalTagChip, GoalRepeatChip } from './goals/GoalChips';
import {
  getGoalProgress, getGoalActivity, getGoalStatus, getFocusGoals, getNextStep, deadlineLabel,
  lastMovedLabel, toggleMilestone, toggleGoalCompleted, readGoalTitle, weeklyLabel, setGoalTag, cleanWeeklyTarget,
  setGoalCheckin, pushDeadline, makeGoal, patchGoal, addMilestone, goalDateKey, getGoalPace, shortDay,
  MILESTONE_XP, FOCUS_GOAL_LIMIT,
} from '../utils/goalUtils';
import { draftToRecords, scheduleStep, freeTags } from '../utils/goalCoach';
import { hasAssistantApiKey } from '../utils/assistantUtils';
import { makeTask } from '../utils/taskUtils';
import { getHabitStreak } from '../utils/habitUtils';
import { knownTags, tagKey } from '../utils/taskTags';

const STATUS_LABEL = { 'on-track': 'Moving', quiet: 'Quiet', behind: 'Behind pace', overdue: 'Overdue', done: 'Done' };
const PACE_BADGE = { behind: 'Behind pace', 'on-pace': 'On pace', ahead: 'Ahead of pace' };

/** What "has the goal moved since we last asked for a step" is keyed on. */
const progressSignature = (goal, todos) => `${(goal.milestones || []).filter((m) => m.completed).length}_${todos.filter((t) => String(t.goalId) === String(goal.id) && t.completed).length}`;

const EVENT_META = {
  task: { Icon: ListChecks, verb: 'Task done' },
  habit: { Icon: Flame, verb: 'Habit' },
  focus: { Icon: Timer, verb: 'Focus' },
  block: { Icon: CalendarCheck, verb: 'Time block' },
  milestone: { Icon: Flag, verb: 'Milestone' },
  checkin: { Icon: CircleCheck, verb: 'Checked in' },
};

// ─── Quick add ───────────────────────────────────────────────────────────────

// One line is enough: the title sets the tag and the weekly count when it says them
// ("5 nights a week"), until you pick one yourself (undefined = follow the title).
function GoalQuickAdd({ onAdd, onShape, now, autoFocus, tagProps, openTags }) {
  const [title, setTitle] = useState('');
  const [deadline, setDeadline] = useState(null);
  const [tagPick, setTagPick] = useState(undefined);
  const [repeatPick, setRepeatPick] = useState(undefined);
  const read = readGoalTitle(title, openTags);
  const tag = tagPick === undefined ? read.tag : tagPick;
  const weeklyTarget = repeatPick === undefined ? read.weeklyTarget : repeatPick;
  const clear = () => { setTitle(''); setDeadline(null); setTagPick(undefined); setRepeatPick(undefined); };

  const submit = (e) => {
    e.preventDefault();
    if (!title.trim()) return;
    onAdd({ title: title.trim(), deadline, tag, weeklyTarget });
    clear();
  };

  return (
    <form className="gp-add" onSubmit={submit}>
      <div className="gp-add-row">
        <Plus size={18} className="gp-add-plus" aria-hidden="true" />
        <input
          className="gp-add-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="What do you want to achieve?"
          aria-label="New goal"
          enterKeyHint="done"
          maxLength={140}
          autoFocus={autoFocus}
        />
        <button type="button" className="gp-shape-btn" onClick={() => { onShape(title.trim()); clear(); }} title="Let My Assistant plan it: milestones, first tasks, habit, obstacle plan">
          <Sparkles size={14} /> <span>Shape with AI</span>
        </button>
        <button type="submit" className="gp-add-submit" disabled={!title.trim()} aria-label="Add goal">
          <ArrowUp size={16} strokeWidth={2.6} />
        </button>
      </div>
      <div className="gp-chips">
        <GoalTagChip {...tagProps} value={tag} onChange={setTagPick} />
        <GoalRepeatChip value={weeklyTarget} onChange={setRepeatPick} />
        <span className="gp-chips-sep" aria-hidden="true" />
        <DeadlineChips value={deadline} onChange={setDeadline} now={now} />
      </div>
      {tag && <p className="gp-add-hint">Every {tag} task you finish from now on counts toward this goal.</p>}
    </form>
  );
}

// ─── Edit modal ──────────────────────────────────────────────────────────────

function GoalEditModal({ goal, now, onClose, onSave, tagProps }) {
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

// ─── Card pieces ─────────────────────────────────────────────────────────────

function ActivityStrip({ strip, todayKey }) {
  return (
    <div className="gp-strip" aria-label="Last 7 days">
      {strip.map((d) => (
        <span
          key={d.date}
          className={`gp-strip-day${d.count ? ' gp-strip-day--on' : ''}${d.count > 2 ? ' gp-strip-day--strong' : ''}${d.date === todayKey ? ' gp-strip-day--today' : ''}`}
          title={`${shortDay(d.date, todayKey)}: ${d.count ? `${d.count} thing${d.count === 1 ? '' : 's'}${d.minutes ? `, ${d.minutes} min focus` : ''}` : 'nothing'}`}
        />
      ))}
    </div>
  );
}

function ProgressBar({ goal, activity }) {
  const p = getGoalProgress(goal, activity);
  if (p.kind === 'binary') return null;
  const pct = Math.round(p.ratio * 100);
  const label = p.kind === 'weekly' ? `${p.done} of ${p.total} this week` : p.kind === 'numeric'
    ? `${p.done} / ${p.total}${goal.unit ? ` ${goal.unit}` : ''}`
    : `${p.done}/${p.total} milestones`;
  return (
    <div className="gp-progress">
      <div className="gp-progress-track"><div className="gp-progress-fill" style={{ width: `${pct}%` }} /></div>
      <span className="gp-progress-label">{label}</span>
    </div>
  );
}

function InlineAdd({ placeholder, onAdd, label }) {
  const [text, setText] = useState('');
  return (
    <form className="gp-inline-add" onSubmit={(e) => { e.preventDefault(); if (text.trim()) { onAdd(text.trim()); setText(''); } }}>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label={label} maxLength={160} />
      <button type="submit" disabled={!text.trim()} aria-label={label}><Plus size={14} /></button>
    </form>
  );
}

function CoachNote({ children, onDismiss }) {
  return (
    <div className="gp-coach">
      <Sparkles size={13} className="gp-coach-icon" aria-hidden="true" />
      <div className="gp-coach-body">{children}</div>
      {onDismiss && <button type="button" className="gp-item-x gp-coach-x" onClick={onDismiss} aria-label="Dismiss suggestion"><X size={12} /></button>}
    </div>
  );
}

function GoalCard({ goal, data, now, todayKey, expanded, onToggle, actions, coach }) {
  const activity = getGoalActivity(goal, data, now);
  const status = getGoalStatus(goal, activity, now);
  const pace = getGoalPace(goal, now);
  const suggestion = goal.coach?.nextStep || null;
  const busy = coach.busy[goal.id];
  const unstuck = coach.unstuck[goal.id];
  const coachError = coach.errors[goal.id];
  const next = getNextStep(goal, data.todos);
  const openTasks = data.todos.filter((t) => String(t.goalId) === String(goal.id) && !t.completed);
  const linkedHabits = data.habits.filter((h) => String(h.goalId) === String(goal.id));
  const unlinkedHabits = data.habits.filter((h) => h.goalId == null);
  const done = !!goal.completed;
  const hasMore = (goal.milestones || []).length > 0 || linkedHabits.length > 0 || !!(goal.obstacle?.trim() || goal.ifThenPlan?.trim() || goal.notes?.trim());
  const [moreOpen, setMoreOpen] = useState(null); // null = open when there's something in it
  const showMore = moreOpen ?? hasMore;

  return (
    <article className={`gp-card gp-card--${status}${expanded ? ' gp-card--open' : ''}`}>
      <div className="gp-card-head">
        <button type="button" className="gp-card-title-btn" onClick={onToggle} aria-expanded={expanded}>
          <span className={`gp-dot gp-dot--${status}`} aria-label={STATUS_LABEL[status]} />
          <span className="gp-card-title">{goal.title}</span>
          <ChevronDown size={16} className="gp-card-chevron" aria-hidden="true" />
        </button>
        {!done && (
          <button
            type="button"
            className={`gp-icon-btn${goal.pinned ? ' gp-icon-btn--on' : ''}`}
            onClick={() => actions.togglePin(goal)}
            title={goal.pinned ? 'Unpin from focus' : 'Pin to focus'}
            aria-pressed={!!goal.pinned}
          >
            <Pin size={14} />
          </button>
        )}
      </div>

      <p className="gp-card-meta">
        {(!goal.weeklyTarget || goal.deadline) && <span className={status === 'overdue' ? 'gp-meta-alert' : ''}>{deadlineLabel(goal, now)}</span>}
        {goal.weeklyTarget && <>{goal.deadline && <span aria-hidden="true">·</span>}<span>{weeklyLabel(goal.weeklyTarget)}</span></>}
        {goal.tag && <><span aria-hidden="true">·</span><span className="gp-meta-tag" style={{ '--tag': coach.tagColor(goal.tag) }}>{goal.tag}</span></>}
        {!done && <><span aria-hidden="true">·</span><span className={status === 'quiet' ? 'gp-meta-warn' : ''}>{lastMovedLabel(activity)}</span></>}
        {!done && pace && PACE_BADGE[pace.status] && (
          <span className={`gp-pace gp-pace--${pace.status}`} title={`${Math.round(pace.progress * 100)}% done, ${Math.round(pace.expected * 100)}% of the time gone`}>
            {PACE_BADGE[pace.status]}
          </span>
        )}
      </p>

      <ProgressBar goal={goal} activity={activity} />

      {!done && (
        <div className="gp-week">
          <ActivityStrip strip={activity.strip} todayKey={todayKey} />
          <span className="gp-week-text">
            {activity.weekCount ? `${activity.weekCount} this week` : 'Nothing this week'}
            {activity.weekMinutes ? ` · ${activity.weekMinutes}m focus` : ''}
          </span>
        </div>
      )}

      {!done && (!goal.weeklyTarget || next) && (
        <div className="gp-next">
          {next ? (
            <>
              <button
                type="button"
                className="gp-check"
                onClick={() => (next.kind === 'milestone' ? actions.toggleMilestone(goal, next.id) : actions.completeTask(next.id))}
                aria-label={`Mark "${next.text}" done`}
              />
              <span className="gp-next-text"><span className="gp-next-key">Next</span> {next.text}</span>
            </>
          ) : suggestion ? (
            <span className="gp-next-text"><span className="gp-next-key">Next?</span> {suggestion.text}</span>
          ) : (
            <button type="button" className="gp-suggest-btn" onClick={() => actions.suggestStep(goal)} disabled={!!busy}>
              {busy === 'step' ? <><Loader2 size={13} className="gp-spin" /> Thinking…</> : <><Sparkles size={13} /> Suggest a next step</>}
            </button>
          )}
          <button type="button" className="gp-focus-btn" onClick={() => actions.startFocus(goal, next)} title="Start a focus session for this goal">
            <Play size={13} /> Focus
          </button>
        </div>
      )}

      {!done && !next && suggestion && (
        <CoachNote onDismiss={() => actions.dismissStep(goal)}>
          {suggestion.why && <p className="gp-coach-why">{suggestion.why}</p>}
          <div className="gp-coach-actions">
            <button type="button" className="gp-btn gp-btn--primary" onClick={() => actions.acceptStep(goal)}>
              <Plus size={13} /> {goal.targetValue != null ? 'Add as task' : 'Add as milestone'}
            </button>
          </div>
        </CoachNote>
      )}

      {!done && ['quiet', 'behind', 'overdue'].includes(status) && !unstuck && (
        <button type="button" className="gp-unstuck-btn" onClick={() => actions.getUnstuck(goal)} disabled={!!busy}>
          {busy === 'unstuck' ? <><Loader2 size={13} className="gp-spin" /> Finding the smallest step…</> : <><LifeBuoy size={13} /> Get unstuck</>}
        </button>
      )}

      {!done && unstuck && (
        <CoachNote onDismiss={() => actions.clearUnstuck(goal)}>
          <p className="gp-coach-step">{unstuck.step} <span className="gp-coach-min">~{unstuck.minutes} min</span></p>
          {unstuck.why && <p className="gp-coach-why">{unstuck.why}</p>}
          {unstuck.done ? (
            <p className="gp-coach-done"><Check size={13} /> {unstuck.done}</p>
          ) : (
            <div className="gp-coach-actions">
              <button type="button" className="gp-btn gp-btn--primary" onClick={() => actions.unstuckToTask(goal)}><ListChecks size={13} /> Add as task</button>
              <button type="button" className="gp-btn" onClick={() => actions.unstuckToBlock(goal)}><CalendarPlus size={13} /> Schedule it</button>
            </div>
          )}
        </CoachNote>
      )}

      {coachError && <p className="gp-draft-error" role="alert">{coachError}</p>}

      {expanded && (
        <div className="gp-detail">
          {goal.targetValue != null && !done && (
            <div className="gp-stepper">
              <button type="button" onClick={() => actions.adjustValue(goal, -1)} aria-label="Minus one">−</button>
              <span>{goal.currentValue || 0} / {goal.targetValue}{goal.unit ? ` ${goal.unit}` : ''}</span>
              <button type="button" onClick={() => actions.adjustValue(goal, 1)} aria-label="Plus one">+</button>
            </div>
          )}

          <section className="gp-sub">
            <h4 className="gp-sub-title">Tasks{goal.tag && !done && <span className="gp-sub-hint">Everything tagged {goal.tag} lands here</span>}</h4>
            {openTasks.map((t) => (
              <div key={t.id} className="gp-item">
                <button type="button" className="gp-check" onClick={() => actions.completeTask(t.id)} aria-label={`Complete ${t.text}`} />
                <span className="gp-item-text">{t.text}</span>
              </div>
            ))}
            {!done && <InlineAdd placeholder="Add a task for this week…" label="Add task" onAdd={(text) => actions.addTask(goal, text)} />}
          </section>

          {(hasMore || !done) && (
            <button type="button" className="gp-more" onClick={() => setMoreOpen(!showMore)} aria-expanded={showMore}>
              <ChevronDown size={14} className={showMore ? 'gp-rot' : ''} /> {showMore ? 'Less' : 'More: milestones, habits'}
            </button>
          )}

          {showMore && <>
          {!goal.weeklyTarget && <section className="gp-sub">
            <h4 className="gp-sub-title">Milestones</h4>
            {(goal.milestones || []).map((m) => (
              <div key={m.id} className={`gp-item${m.completed ? ' gp-item--done' : ''}`}>
                <button type="button" className={`gp-check${m.completed ? ' gp-check--on' : ''}`} onClick={() => actions.toggleMilestone(goal, m.id)}
                  aria-label={m.completed ? `Untick ${m.text}` : `Tick ${m.text}`}>
                  {m.completed && <Check size={11} strokeWidth={3} />}
                </button>
                <span className="gp-item-text">{m.text}</span>
                {!m.completed && (
                  <button type="button" className="gp-item-x" onClick={() => actions.deleteMilestone(goal, m.id)} aria-label={`Remove ${m.text}`}><X size={12} /></button>
                )}
              </div>
            ))}
            {!done && <InlineAdd placeholder="Add a milestone…" label="Add milestone" onAdd={(text) => actions.addMilestone(goal, text)} />}
          </section>}

          {(linkedHabits.length > 0 || (unlinkedHabits.length > 0 && !done)) && (
            <section className="gp-sub">
              <h4 className="gp-sub-title">Habits</h4>
              <div className="gp-habits">
                {linkedHabits.map((h) => (
                  <span key={h.id} className="gp-habit-chip">
                    <Flame size={12} /> {h.name || h.text} <strong>{getHabitStreak(h)}</strong>
                    <button type="button" onClick={() => actions.unlinkHabit(h.id)} aria-label={`Unlink ${h.name}`}><X size={11} /></button>
                  </span>
                ))}
                {unlinkedHabits.length > 0 && !done && (
                  <select className="gp-habit-select" value="" aria-label="Link a habit"
                    onChange={(e) => { if (e.target.value) actions.linkHabit(goal.id, e.target.value); }}>
                    <option value="">+ Link a habit…</option>
                    {unlinkedHabits.map((h) => <option key={h.id} value={String(h.id)}>{h.name || h.text}</option>)}
                  </select>
                )}
              </div>
            </section>
          )}

          {(goal.obstacle?.trim() || goal.ifThenPlan?.trim()) && (
            <div className="gp-woop">
              {goal.obstacle?.trim() && <p><span>Obstacle</span>{goal.obstacle}</p>}
              {goal.ifThenPlan?.trim() && <p><span>If → then</span>{goal.ifThenPlan}</p>}
            </div>
          )}
          {goal.notes?.trim() && <p className="gp-notes">{goal.notes}</p>}
          </>}

          {activity.events.length > 0 && (
            <section className="gp-sub">
              <h4 className="gp-sub-title">Recent progress</h4>
              <ul className="gp-log">
                {activity.events.slice(0, 6).map((ev, i) => {
                  const { Icon, verb } = EVENT_META[ev.kind];
                  return (
                    <li key={`${ev.kind}_${ev.at}_${i}`}>
                      <Icon size={13} aria-hidden="true" />
                      <span className="gp-log-text">{verb}{ev.kind !== 'checkin' && ev.label ? `: ${ev.label}` : ''}{ev.minutes ? ` · ${ev.minutes}m` : ''}</span>
                      <span className="gp-log-day">{shortDay(ev.date, todayKey)}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <div className="gp-actions">
            {!done && !activity.autoMovedToday && (
              <button type="button" className={`gp-btn${goal.checkins?.[todayKey] ? ' gp-btn--on' : ''}`}
                onClick={() => actions.setCheckin(goal, !goal.checkins?.[todayKey])}>
                <CircleCheck size={14} /> {goal.weeklyTarget
                  ? (goal.checkins?.[todayKey] ? 'Kept it today' : 'I kept it today')
                  : (goal.checkins?.[todayKey] ? 'Moved it today' : 'I moved it today')}
              </button>
            )}
            {status === 'overdue' && (
              <button type="button" className="gp-btn" onClick={() => actions.pushDeadline(goal)}><CalendarPlus size={14} /> +1 week</button>
            )}
            <button type="button" className={`gp-btn${done ? '' : ' gp-btn--primary'}`} onClick={() => actions.toggleComplete(goal)}>
              <Check size={14} /> {done ? 'Reopen' : 'Mark achieved'}
            </button>
            <span className="gp-actions-spacer" />
            <button type="button" className="gp-icon-btn" onClick={() => actions.edit(goal)} title="Edit" aria-label="Edit goal"><Pencil size={14} /></button>
            <button type="button" className="gp-icon-btn gp-icon-btn--danger" onClick={() => actions.remove(goal)} title="Delete" aria-label="Delete goal"><Trash2 size={14} /></button>
          </div>
        </div>
      )}
    </article>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

const GoalsPage = ({
  northStar, onSaveNorthStar, goals = [], setGoals, todos = [], setTodos, onLogActivity, habits = [], setHabits,
  pomodoroSessions = [], calendarEvents = [], setCalendarEvents, plannerSettings, onCompleteTask, onStartFocus, coachApi,
  taskTags, onCreateTag, onSaveGoal, onDropGoal, goalIdeas,
}) => {
  const [expandedId, setExpandedId] = useState(null);
  const [drafting, setDrafting] = useState(null); // the rough text, while the AI draft sheet is open
  const [coachBusy, setCoachBusy] = useState({});
  const [coachErrors, setCoachErrors] = useState({});
  const [unstuck, setUnstuck] = useState({});
  const [editingId, setEditingId] = useState(null);
  const [showDone, setShowDone] = useState(false);
  const now = new Date();
  const todayKey = goalDateKey(now);
  const data = useMemo(() => ({ todos, habits, pomodoroSessions, calendarEvents }), [todos, habits, pomodoroSessions, calendarEvents]);

  const focus = getFocusGoals(goals);
  const focusIds = new Set(focus.map((g) => g.id));
  const others = goals.filter((g) => !g.completed && !focusIds.has(g.id));
  const doneGoals = goals.filter((g) => g.completed).sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));
  const pinnedCount = goals.filter((g) => g.pinned && !g.completed).length;

  const week = goals.filter((g) => !g.completed).reduce((acc, g) => {
    const a = getGoalActivity(g, data, now);
    acc.count += a.weekCount;
    acc.minutes += a.weekMinutes;
    const st = getGoalStatus(g, a, now);
    if (st === 'quiet' || st === 'behind') acc.quiet += 1;
    return acc;
  }, { count: 0, minutes: 0, quiet: 0 });

  // Saving a goal as completed logs it and opens "What's next?" (App's saveGoal).
  const replace = (goalId, next) => onSaveGoal({ ...next, id: goalId });
  const tags = useMemo(() => knownTags(taskTags, todos), [taskTags, todos]);
  const tagProps = { tags, goals, onCreateTag };

  const actions = {
    togglePin: (goal) => replace(goal.id, patchGoal(goal, { pinned: !goal.pinned })),
    toggleComplete: (goal) => {
      const { goal: updated } = toggleGoalCompleted(goal);
      replace(goal.id, updated);
      if (updated.completed) setExpandedId(null);
    },
    toggleMilestone: (goal, milestoneId) => {
      const { goal: updated, justCompleted, milestoneText } = toggleMilestone(goal, milestoneId);
      const allDone = updated.milestones.length > 0 && updated.milestones.every((m) => m.completed);
      replace(goal.id, allDone && !updated.completed ? toggleGoalCompleted(updated).goal : updated);
      if (justCompleted) onLogActivity?.(MILESTONE_XP, { source: 'milestone', label: milestoneText });
    },
    addMilestone: (goal, text) => replace(goal.id, addMilestone(goal, text)),
    deleteMilestone: (goal, id) => replace(goal.id, patchGoal(goal, { milestones: goal.milestones.filter((m) => m.id !== id) })),
    adjustValue: (goal, delta) => {
      const value = Math.max(0, Math.min(goal.targetValue, (goal.currentValue || 0) + delta));
      // Raising the number is progress made today.
      const next = delta > 0 ? setGoalCheckin({ ...goal, currentValue: value }, todayKey, true) : patchGoal(goal, { currentValue: value });
      replace(goal.id, value >= goal.targetValue && !goal.completed ? toggleGoalCompleted(next).goal : next);
    },
    setCheckin: (goal, on) => replace(goal.id, setGoalCheckin(goal, todayKey, on)),
    pushDeadline: (goal) => replace(goal.id, pushDeadline(goal, 7, now)),
    addTask: (goal, text) => setTodos((prev) => [...prev, { ...makeTask({ text, when: 'this-week' }), goalId: goal.id }]),
    completeTask: (taskId) => onCompleteTask?.(taskId),
    linkHabit: (goalId, habitId) => setHabits((prev) => prev.map((h) => (String(h.id) === String(habitId) ? { ...h, goalId } : h))),
    unlinkHabit: (habitId) => setHabits((prev) => prev.map((h) => (h.id === habitId ? { ...h, goalId: null } : h))),
    startFocus: (goal, next) => onStartFocus?.(goal, next),
    suggestStep: (goal) => requestStep(goal),
    // A number goal's % comes from its number, so its next step becomes a task
    // (a milestone would switch the bar over to milestones).
    acceptStep: (goal) => {
      const step = goal.coach?.nextStep;
      if (!step) return;
      const cleared = { coach: { ...goal.coach, nextStep: null } };
      if (goal.targetValue != null) {
        setTodos((prev) => [...prev, { ...makeTask({ text: step.text, when: 'this-week' }), goalId: goal.id }]);
        replace(goal.id, patchGoal(goal, cleared));
      } else {
        replace(goal.id, patchGoal(addMilestone(goal, step.text), cleared));
      }
    },
    dismissStep: (goal) => replace(goal.id, patchGoal(goal, { coach: { ...goal.coach, nextStep: null } })),
    getUnstuck: async (goal) => {
      setCoach(goal.id, 'unstuck');
      const res = await coachApi.getUnstuck(goal);
      setCoach(goal.id, null, res.ok ? null : res.error);
      if (res.ok) setUnstuck((u) => ({ ...u, [goal.id]: res.unstuck }));
    },
    clearUnstuck: (goal) => setUnstuck((u) => { const next = { ...u }; delete next[goal.id]; return next; }),
    unstuckToTask: (goal) => {
      const u = unstuck[goal.id];
      setTodos((prev) => [...prev, { ...makeTask({ text: u.step, when: 'today' }), goalId: goal.id }]);
      setUnstuck((all) => ({ ...all, [goal.id]: { ...u, done: 'On today’s tasks' } }));
    },
    unstuckToBlock: (goal) => {
      const u = unstuck[goal.id];
      const placed = scheduleStep({ goal, step: u.step, minutes: u.minutes, calendarEvents, settings: plannerSettings, now: new Date() });
      if (!placed) { setCoach(goal.id, null, 'No free time left today or tomorrow. Add it as a task instead.'); return; }
      setCalendarEvents((prev) => [...prev, placed.event]);
      const when = `${placed.dateKey === todayKey ? 'today' : 'tomorrow'} at ${new Date(2000, 0, 1, placed.event.startHour, placed.event.startMin).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
      setUnstuck((all) => ({ ...all, [goal.id]: { ...u, done: `Scheduled ${when}` } }));
    },
    edit: (goal) => setEditingId(goal.id),
    // Its tasks and habits stay, just unlinked, and the toast can undo it.
    remove: (goal) => { onDropGoal(goal); setExpandedId(null); },
  };

  const setCoach = (goalId, busy, error = null) => {
    setCoachBusy((b) => ({ ...b, [goalId]: busy }));
    setCoachErrors((e) => ({ ...e, [goalId]: error }));
  };

  // Asks My Assistant for a goal's next step and keeps it on the goal until it's
  // added or dismissed. `askedFor` records the progress it was asked at, so the
  // automatic ask below doesn't repeat until the goal has moved again.
  const requestStep = async (goal, { background = false } = {}) => {
    setCoach(goal.id, 'step');
    const signature = progressSignature(goal, todos);
    const res = await coachApi.suggestNextStep(goal, { background });
    setCoach(goal.id, null, res.ok ? null : res.error);
    setGoals((prev) => prev.map((g) => (g.id === goal.id
      ? patchGoal(g, { coach: { ...g.coach, askedFor: signature, ...(res.ok ? { nextStep: res.step } : {}) } })
      : g)));
  };

  // Auto next step: a focus goal that has run out of steps (and has moved since the
  // last ask) gets one suggested without a tap. Once per goal per page visit.
  const autoAsked = useRef(new Set());
  useEffect(() => {
    if (!coachApi || !hasAssistantApiKey()) return;
    getFocusGoals(goals).forEach((g) => {
      if (g.weeklyTarget || autoAsked.current.has(g.id) || getNextStep(g, todos) || g.coach?.nextStep) return;
      if (g.coach?.askedFor === progressSignature(g, todos)) return;
      autoAsked.current.add(g.id);
      requestStep(g, { background: true });
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goals, todos]);

  const createFromDraft = (draft, options) => {
    const { goal, tasks, habit } = draftToRecords(draft, options);
    setGoals((prev) => [goal, ...prev]);
    if (tasks.length) setTodos((prev) => [...prev, ...tasks]);
    if (habit?.create) setHabits((prev) => [...prev, habit.create]);
    if (habit?.linkId != null) setHabits((prev) => prev.map((h) => (String(h.id) === String(habit.linkId) ? { ...h, goalId: goal.id } : h)));
    setDrafting(null);
    setExpandedId(goal.id);
  };

  const addGoal = (fields) => {
    const goal = makeGoal(fields);
    setGoals((prev) => [goal, ...prev]);
  };

  const editing = goals.find((g) => g.id === editingId) || null;

  const renderCard = (goal) => (
    <GoalCard
      key={goal.id}
      goal={goal}
      data={data}
      now={now}
      todayKey={todayKey}
      expanded={expandedId === goal.id}
      onToggle={() => setExpandedId((id) => (id === goal.id ? null : goal.id))}
      actions={actions}
      coach={{ busy: coachBusy, errors: coachErrors, unstuck, tagColor: (name) => tags.find((t) => tagKey(t.name) === tagKey(name))?.color }}
    />
  );

  const active = focus.length + others.length;

  return (
    <div className="gp-page">
      <header className="gp-page-header">
        <h1 className="gp-page-title">Goals</h1>
        <p className="gp-page-subtitle">
          {active === 0
            ? 'Write down what you want and give it a tag. Every task with that tag counts as progress.'
            : `This week: ${week.count} thing${week.count === 1 ? '' : 's'} moved your goals${week.minutes ? ` · ${week.minutes}m focus` : ''}${week.quiet ? ` · ${week.quiet} need${week.quiet === 1 ? 's' : ''} attention` : ''}`}
        </p>
      </header>

      <GoalQuickAdd onAdd={addGoal} onShape={(text) => setDrafting(text)} now={now} autoFocus={active === 0} tagProps={tagProps} openTags={freeTags({ goals, todos, user: { taskTags } })} />

      {goalIdeas?.ideas.length > 0 && (
        <section className="gp-section">
          <div className="gp-section-header">
            <h2 className="gp-section-title">Ideas</h2>
            <span className="gp-section-hint">From your tasks, calendar and journal</span>
          </div>
          <GoalIdeas api={goalIdeas} />
        </section>
      )}

      {focus.length > 0 && (
        <section className="gp-section">
          <div className="gp-section-header">
            <h2 className="gp-section-title">Focus</h2>
            <span className="gp-section-hint">
              {pinnedCount > FOCUS_GOAL_LIMIT
                ? `${pinnedCount} pinned, only ${FOCUS_GOAL_LIMIT} fit here`
                : pinnedCount ? 'Pinned first, then soonest deadline' : 'Soonest deadlines · pin to choose'}
            </span>
          </div>
          <div className="gp-grid">{focus.map(renderCard)}</div>
        </section>
      )}

      {others.length > 0 && (
        <section className="gp-section">
          <div className="gp-section-header">
            <h2 className="gp-section-title">Also active</h2>
            <span className="gp-section-count">{others.length}</span>
          </div>
          <div className="gp-grid">{others.map(renderCard)}</div>
        </section>
      )}

      <NorthStarCard northStar={northStar} onSave={onSaveNorthStar} />

      {doneGoals.length > 0 && (
        <section className="gp-section">
          <button type="button" className="gp-done-toggle" onClick={() => setShowDone((v) => !v)} aria-expanded={showDone}>
            <ChevronDown size={15} className={showDone ? 'gp-rot' : ''} /> Achieved <span className="gp-section-count">{doneGoals.length}</span>
          </button>
          {showDone && <div className="gp-grid">{doneGoals.map(renderCard)}</div>}
        </section>
      )}

      {drafting !== null && (
        <GoalDraftSheet
          initialText={drafting}
          now={now}
          tagProps={tagProps}
          onDraft={coachApi.draftGoal}
          onCreate={createFromDraft}
          onClose={() => setDrafting(null)}
        />
      )}

      {editing && (
        <GoalEditModal
          goal={editing}
          now={now}
          onClose={() => setEditingId(null)}
          tagProps={tagProps}
          onSave={({ tag, weeklyTarget, ...fields }) => {
            replace(editing.id, patchGoal(setGoalTag(editing, tag), { ...fields, weeklyTarget: cleanWeeklyTarget(weeklyTarget) }));
            setEditingId(null);
          }}
        />
      )}
    </div>
  );
};

export default GoalsPage;
