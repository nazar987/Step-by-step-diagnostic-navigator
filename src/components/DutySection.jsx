import { useEffect, useRef, useState } from 'react';
import { Radio } from 'lucide-react';
import HomeLink from './HomeLink.jsx';
import { DutySync } from './DutySync.jsx';

const channel = 'dc-duty-frame-v1';
const frameOrigin = window.location.protocol === 'file:' ? '*' : window.location.origin;

export default function DutySection({ active, api }) {
  const frame = useRef(null);
  const syncButton = useRef(null);
  const ready = useRef(false);
  const pending = useRef(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [status, setStatus] = useState({ state: 'idle' });
  const [conflicts, setConflicts] = useState([]);
  const [syncError, setSyncError] = useState('');

  function send(type, value) {
    frame.current?.contentWindow?.postMessage({ channel, type, value }, frameOrigin);
  }

  useEffect(() => {
    let current = true;
    let statusEventReceived = false;
    let documentEventReceived = false;
    const showError = message => { if (current) setSyncError(message); };
    const receive = document => {
      if (!current || !document) return;
      if (ready.current) send('merge', document);
      else pending.current = document;
    };

    function onMessage(event) {
      const { source, origin, data } = event;
      if (source !== frame.current?.contentWindow || data?.channel !== channel ||
          (frameOrigin !== '*' && origin !== frameOrigin)) return;
      if (data.type === 'ready') {
        ready.current = true;
        send('initialize', { sync: Boolean(api), device: api?.device });
        if (pending.current) {
          send('merge', pending.current);
          pending.current = null;
        }
      } else if (data.type === 'report') {
        import('../duty-export.js')
          .then(({ saveDutyReport }) => saveDutyReport(data.value))
          .then(saved => send('report-result', { saved }))
          .catch(() => send('report-result', { error: true }));
      } else if (api && data.type === 'document') {
        setConflicts(data.value.conflicts);
        setSyncError('');
        api.publish(data.value.document).catch(() => showError('Не удалось передать журнал синхронизации.'));
      } else if (api && data.type === 'sync-error') {
        showError(data.value);
      }
    }

    window.addEventListener('message', onMessage);
    const offStatus = api?.onStatus(value => {
      statusEventReceived = true;
      if (current) setStatus(value);
    });
    const offDocument = api?.onDocument(document => {
      documentEventReceived = true;
      receive(document);
    });
    api?.getStatus().then(value => {
      if (current && !statusEventReceived) setStatus(value);
    }).catch(() => showError('Синхронизация недоступна.'));
    api?.getDocument().then(document => { if (!documentEventReceived) receive(document); }).catch(() => {});
    send('ping');

    return () => {
      current = false;
      window.removeEventListener('message', onMessage);
      offStatus?.();
      offDocument?.();
    };
  }, [api]);

  const caption = conflicts.length
    ? 'Конфликты · ' + conflicts.length
    : ({ connected: 'В сети', searching: 'Идёт поиск', offline: 'Нет связи' }[status.state] || 'Синхронизация');
  const syncStatus = syncError ? { ...status, message: syncError } : status;

  return (
    <div className="duty-section" hidden={!active}>
      <header className="duty-section-header">
        <HomeLink />
        {api && (
          <button type="button" className="button secondary small-button duty-sync-button"
            ref={syncButton} aria-label="Синхронизация графика" data-state={status.state}
            aria-describedby="duty-section-sync-status" aria-haspopup="dialog" onClick={() => setDialogOpen(true)}>
            <Radio aria-hidden="true" size={17} />
            <span id="duty-section-sync-status">{caption}</span>
          </button>
        )}
      </header>
      <iframe ref={frame} title="График дежурств" src="./duty-schedule.html"
        sandbox="allow-scripts allow-same-origin allow-forms allow-downloads" />
      {active && dialogOpen && (
        <DutySync api={api} status={syncStatus} conflicts={conflicts} mobile={api.device === 'android'}
          onResolve={(key, value) => send('resolve', { key, value })}
          onClose={() => {
            setDialogOpen(false);
            requestAnimationFrame(() => syncButton.current?.focus());
          }} />
      )}
    </div>
  );
}
