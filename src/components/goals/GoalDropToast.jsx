import React, { useEffect } from 'react';
import { Trash2 } from 'lucide-react';
import './GoalDropToast.css';

const SHOWN_MS = 8000;

/** "Goal dropped · Undo", on whichever page it happened. Mount with a key per drop. */
export default function GoalDropToast({ title, onUndo, onDone }) {
  useEffect(() => {
    const t = setTimeout(onDone, SHOWN_MS);
    return () => clearTimeout(t);
  }, [onDone]);

  return (
    <div className="goal-drop-toast" role="status">
      <Trash2 size={15} aria-hidden="true" />
      <span className="goal-drop-text"><strong>Goal dropped</strong><span>{title}</span></span>
      <button type="button" onClick={onUndo}>Undo</button>
    </div>
  );
}
