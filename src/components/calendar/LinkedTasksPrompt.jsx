import { useEffect, useState } from 'react';
import { Check, X } from 'lucide-react';
import './LinkedTasksPrompt.css';

/**
 * Asked right after a block is marked done: which of its still-open linked tasks are
 * done too? All start ticked. The block is already done either way.
 */
export default function LinkedTasksPrompt({ blockTitle, tasks, onComplete, onClose }) {
  const [picked, setPicked] = useState(() => new Set(tasks.map((t) => t.id)));
  const toggle = (id) => setPicked((prev) => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const one = tasks.length === 1;
  return (
    <div className="cal-modal-overlay clt-overlay" onClick={onClose}>
      <div className="cal-modal clt-modal" role="dialog" aria-modal="true" aria-label="Complete linked tasks" onClick={(e) => e.stopPropagation()}>
        <div className="cal-modal-header">
          <h3>{one ? 'Complete its task too?' : 'Complete its tasks too?'}</h3>
          <button type="button" className="cal-modal-close" onClick={onClose} aria-label="Close"><X size={14} strokeWidth={3} /></button>
        </div>
        <div className="cal-modal-body">
          <p className="clt-lead"><strong>{blockTitle}</strong> is done. {one ? 'This task is linked to it:' : 'These tasks are linked to it:'}</p>
          <ul className="clt-list">
            {tasks.map((t) => (
              <li key={t.id}>
                <button type="button" role="checkbox" aria-checked={picked.has(t.id)} className="clt-item" onClick={() => toggle(t.id)}>
                  <span className="clt-box"><Check size={11} strokeWidth={3.5} /></span>
                  <span className="clt-text">{t.text}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div className="cal-modal-footer">
          <button type="button" className="cal-btn cal-btn--ghost" onClick={onClose}>{one ? 'Keep it open' : 'Keep them open'}</button>
          <button type="button" className="cal-btn cal-btn--primary" disabled={!picked.size} onClick={() => onComplete([...picked])} autoFocus>
            {one ? 'Complete task' : `Complete ${picked.size} task${picked.size === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </div>
  );
}
