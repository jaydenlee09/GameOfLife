import React from 'react';
import { Check, Flag, Repeat, Star, X } from 'lucide-react';
import { getFocusGoals, getGoalActivity, getGoalProgress, getNextStep, goalsToAskAbout, progressText, setGoalCheckin, winTextForGoal } from '../../utils/goalUtils';
import { shiftDateKey } from '../../utils/scoreUtils';
import { Block } from '../dailyLog/Blocks';
import GoalWeekCheck from './GoalWeekCheck';
import GoalIdeas from './GoalIdeas';
import './GoalMorning.css';

// The goals inside the morning journal: yesterday's yes/no for the repeating ones,
// and the top three in front of you while you pick today's win.

const dayName = (dateKey) => {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'long' });
};

/** "Did you keep it yesterday?" One Yes/No per repeating goal. Null when there's nothing to ask. */
export function YesterdayGoals({ goals, setGoals, goalData, todayKey }) {
  const yesterday = shiftDateKey(todayKey, -1);
  const asks = setGoals ? goalsToAskAbout(goals, goalData, todayKey) : [];
  if (!asks.length) return null;
  const answer = (goal, on) => setGoals((prev) => prev.map((g) => (g.id === goal.id
    ? setGoalCheckin(g, yesterday, on, Date.now(), { keepNo: true }) : g)));

  return (
    <Block Icon={Repeat} title="Did you keep it yesterday?" hint={`Counts for ${dayName(yesterday)}`} area="goalask">
      <div className="gm-asks">
        {asks.map((g) => {
          const said = g.checkins?.[yesterday];
          return (
            <div key={g.id} className="gm-ask">
              <span className="gm-ask-title">{g.title}</span>
              <span className="gm-yesno" role="radiogroup" aria-label={`${g.title}, yesterday`}>
                <button type="button" role="radio" aria-checked={!!said} className={`cd-seg-btn cd-seg-btn--success${said ? ' active' : ''}`} onClick={() => answer(g, true)}>Yes</button>
                <button type="button" role="radio" aria-checked={said === false} className={`cd-seg-btn${said === false ? ' active' : ''}`} onClick={() => answer(g, false)}>No</button>
              </span>
            </div>
          );
        })}
      </div>
    </Block>
  );
}

/** With no open goal: what could be one. Otherwise up to three goals, each with where it stands and one tap to make its next step today's win. */
export function MorningGoals({ goals, goalData, ideas, weekApi, winGoalId, onPick, now }) {
  const focus = getFocusGoals(goals);
  if (!focus.length) {
    return ideas?.ideas.length ? (
      <Block Icon={Flag} title="You have no goal right now" hint="Start one from what you already do" area="mgoals">
        <GoalIdeas api={ideas} />
      </Block>
    ) : null;
  }
  return (
    <Block Icon={Flag} title="Your goals" hint="Which one moves today?" area="mgoals">
      {now.getDay() === 1 && (
        <GoalWeekCheck goals={goals} goalData={goalData} now={now} api={weekApi}>
          {(list) => <div className="gw-inset"><h4 className="gw-inset-title">New week: keep, change or drop?</h4>{list}</div>}
        </GoalWeekCheck>
      )}
      <ul className="gm-goals">
        {focus.map((g) => {
          const progress = progressText(g, getGoalProgress(g, getGoalActivity(g, goalData, now)), now);
          const next = getNextStep(g, goalData.todos);
          const picked = winGoalId === g.id;
          return (
            <li key={g.id} className={`gm-goal${picked ? ' is-picked' : ''}`}>
              <span className="gm-goal-main">
                <span className="gm-goal-title">{g.title}</span>
                <span className="gm-goal-sub">{[progress, next && `Next: ${next.text}`].filter(Boolean).join(' · ')}</span>
              </span>
              <button type="button" className="cd-chip gm-pick" aria-pressed={picked} onClick={() => onPick({ win: winTextForGoal(g, goalData.todos), winGoalId: g.id })}>
                {picked ? <><Check size={13} /> Today’s win</> : <><Star size={13} /> Make it today’s win</>}
              </button>
            </li>
          );
        })}
      </ul>
    </Block>
  );
}

/** Under the win: which goal "Did it" will count for tonight, with a way to say it doesn't. */
export function WinGoalNote({ goals, winGoalId, onClear }) {
  const goal = winGoalId && (goals || []).find((g) => g.id === winGoalId && !g.completed);
  if (!goal) return null;
  return (
    <p className="gm-win-note">
      <Flag size={12} /> <span>Doing it counts toward {goal.title}</span>
      {onClear && <button type="button" onClick={onClear} aria-label={`Don’t count it toward ${goal.title}`}><X size={13} /></button>}
    </p>
  );
}
