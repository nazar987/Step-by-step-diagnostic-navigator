import { useCallback, useEffect, useRef, useState } from 'react';
import { Radio } from 'lucide-react';
import HomeLink from './HomeLink.jsx';
import { DutySync } from './DutySync.jsx';

const channel = 'dc-duty-frame-v1';
const frameOrigin = window.location.protocol === 'file:' ? '*' : window.location.origin;

function saveReport(report, send) {
  import('../duty-export.js')
    .then(({ saveDutyReport }) => saveDutyReport(report))
    .then(saved => send('report-result', { saved }))
    .catch(() => send('report-result', { error: true }));
}

function isFrameMessage({ source, origin, data }, frameWindow) {
  if (source !== frameWindow || data?.channel !== channel) return false;
  return frameOrigin === '*' || origin === frameOrigin;
}

function useDutyFrame(frame, api) {
  const ready = useRef(false);
  const pending = useRef(null);
  const [status, setStatus] = useState({ state: 'idle' });
  const [conflicts, setConflicts] = useState([]);
  const [syncError, setSyncError] = useState('');

  const send = useCallback((type, value) => {
    frame.current?.contentWindow?.postMessage({ channel, type, value }, frameOrigin);
  }, [frame]);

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

    function initializeFrame() {
      ready.current = true;
      send('initialize', { sync: Boolean(api), device: api?.device });
      if (pending.current) {
        send('merge', pending.current);
        pending.current = null;
      }
    }

    const actions = new Map([
      ['ready', initializeFrame],
      ['report', report => saveReport(report, send)],
    ]);
    if (api) {
      actions.set('document', ({ conflicts, document }) => {
        setConflicts(conflicts);
        setSyncError('');
        api.publish(document).catch(() => showError('Не удалось передать журнал синхронизации.'));
      });
      actions.set('sync-error', showError);
    }

    function onMessage(event) {
      if (!isFrameMessage(event, frame.current?.contentWindow)) return;
      actions.get(event.data.type)?.(event.data.value);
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
  }, [api, frame, send]);

  return { status, syncError, conflicts, send };
}

export default function DutySection({ active, api }) {
  const frame = useRef(null);
  const syncButton = useRef(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const { status, syncError, conflicts, send } = useDutyFrame(frame, api);
  useEffect(() => {
    if (!active) send('lock-schedule');
  }, [active, send]);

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
