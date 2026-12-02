import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ChevronDown, Copy, GitMerge, Laptop, Link2, Network, RefreshCw, ShieldCheck, Smartphone, Unlink2, WifiOff, X } from 'lucide-react';
import './duty-sync.css';

const connectionStates = {
  idle: ['Готово к сопряжению', 'Сохранённые правки доступны на этом устройстве.'],
  searching: ['Ищем второе устройство', 'Оставьте приложение открытым на обоих устройствах.'],
  connected: ['Устройства связаны', 'Правки передаются автоматически.'],
  offline: ['Второе устройство вне сети', 'Пара сохранена. Обмен продолжится автоматически при подключении.'],
  error: ['Связь недоступна', 'Проверьте подключение обоих устройств к локальной сети.'],
};

const syncTime = new Intl.DateTimeFormat('ru', { dateStyle: 'short', timeStyle: 'short' });

function messageInRussian(message, fallback = '') {
  if (typeof message !== 'string') return fallback;
  const cleaned = message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '').trim();
  return cleaned.length <= 180 && /[А-Яа-яЁё]/.test(cleaned) ? cleaned : fallback;
}

function SearchMonitor({ phase, mobile }) {
  const [title, description] = connectionStates[phase];
  const PeerIcon = phase === 'connected' ? Check : phase === 'offline' ? WifiOff : Laptop;
  const LocalIcon = mobile ? Smartphone : Laptop;
  return (
    <div className="duty-sync-monitor" data-state={phase}>
      <div className="duty-sync-radar" aria-hidden="true">
        <div className="duty-sync-radar-disc">
          <div className="duty-sync-radar-sweep" />
          <span className="duty-sync-signal duty-sync-signal-first" />
          <span className="duty-sync-signal duty-sync-signal-second" />
          <span className="duty-sync-signal duty-sync-signal-third" />
        </div>
        <span className="duty-sync-device duty-sync-device-local"><LocalIcon size={37} strokeWidth={1.6} /></span>
        <span className="duty-sync-device duty-sync-device-peer"><PeerIcon size={20} strokeWidth={1.8} /></span>
      </div>
      <div className="duty-sync-monitor-copy" role="status" aria-atomic="true">
        <p className="duty-sync-phase"><i aria-hidden="true" />{title}</p>
        <p>{description}</p>
      </div>
    </div>
  );
}

function AddressField({ value, onChange, required = false }) {
  return (
    <label className="duty-sync-field">
      <span>IP-адрес второго устройства</span>
      <input
        type="text"
        spellCheck={false}
        autoComplete="off"
        maxLength={45}
        placeholder="192.168.1.24"
        value={value}
        onChange={event => onChange(event.target.value)}
        required={required}
      />
    </label>
  );
}

export function DutySync({ api, status = {}, onClose, conflicts = [], onResolve, mobile = false }) {
  const dialogRef = useRef(null);
  const codeInput = useRef(null);
  const inviteInput = useRef(null);
  const [view, setView] = useState('overview');
  const [code, setCode] = useState('');
  const [address, setAddress] = useState('');
  const [invite, setInvite] = useState('');
  const [copyMessage, setCopyMessage] = useState('');
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const paired = Boolean(status.paired);
  const phase = pending === 'search' || pending === 'join' || pending === 'invite'
    ? 'searching'
    : Object.hasOwn(connectionStates, status.state) ? status.state : 'idle';
  const connected = phase === 'connected';
  const details = messageInRussian(status.message);
  const statusTime = Number.isFinite(status.lastSync) && status.lastSync > 0
    ? syncTime.format(status.lastSync)
    : '';
  const localAddresses = Array.isArray(status.addresses) ? status.addresses : [];

  useEffect(() => {
    const dialog = dialogRef.current;
    const opener = document.activeElement;
    dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (view === 'join') codeInput.current?.focus();
  }, [view]);

  async function run(action, execute, fallback) {
    setPending(action);
    setError('');
    try {
      await execute();
    } catch (reason) {
      setError(messageInRussian(reason?.message, fallback));
    } finally {
      setPending('');
    }
  }

  function showInvite() {
    run('invite', async () => {
      const received = await api.createInvite();
      if (typeof received !== 'string' || !received) throw new Error('Не удалось получить код сопряжения.');
      setInvite(received);
      setCopyMessage('');
      setView('overview');
    }, 'Не удалось создать код сопряжения.');
  }

  function submitJoin(event) {
    event.preventDefault();
    const entered = code.trim();
    if (!entered) {
      setError('Введите код со второго устройства.');
      codeInput.current?.focus();
      return;
    }
    run('join', async () => {
      await api.join(entered, address.trim() || undefined);
      setCode('');
      setAddress('');
      setView('overview');
    }, 'Не удалось подключиться. Проверьте код и адрес второго устройства.');
  }

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(invite);
      setCopyMessage('Код скопирован.');
    } catch {
      inviteInput.current?.focus();
      inviteInput.current?.select();
      setCopyMessage('Код выделен. Нажмите Ctrl+C, чтобы скопировать.');
    }
  }

  function search(manualAddress) {
    run('search', async () => {
      await api.search(manualAddress);
      setAddress('');
      setView('overview');
    }, 'Не удалось запустить поиск. Проверьте локальное подключение.');
  }

  function disconnect() {
    run('disconnect', async () => {
      await api.disconnect();
      setInvite('');
      setAddress('');
      setCopyMessage('');
      setView('overview');
    }, 'Не удалось разорвать пару.');
  }

  function changeView(next) {
    setView(next);
    setError('');
    setAddress('');
  }

  return (
    <dialog
      className="duty-sync-dialog"
      aria-labelledby="duty-sync-heading"
      ref={dialogRef}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => { if (event.target === dialogRef.current) onClose(); }}
    >
      <header className="duty-sync-header">
        <div className="duty-sync-heading">
          <span aria-hidden="true"><Network size={20} /></span>
          <h2 id="duty-sync-heading">Синхронизация по сети</h2>
        </div>
        <button type="button" className="duty-sync-close" aria-label="Закрыть синхронизацию" title="Закрыть" onClick={onClose}><X aria-hidden="true" size={21} /></button>
      </header>

      <div className="duty-sync-grid">
        <SearchMonitor phase={phase} mobile={mobile} />
        <div className="duty-sync-controls">
          {view === 'join' && !paired ? (
            <form className="duty-sync-stack" onSubmit={submitJoin}>
              <button type="button" className="duty-sync-text" onClick={() => changeView('overview')} disabled={Boolean(pending)}><ArrowLeft aria-hidden="true" size={16} /> Назад</button>
              <h3>Подключение к устройству</h3>
              <label className="duty-sync-field">
                <span>Код сопряжения</span>
                <input ref={codeInput} type="text" spellCheck={false} autoComplete="off" maxLength={128} placeholder="Вставьте код со второго устройства" value={code} onChange={event => setCode(event.target.value)} required />
              </label>
              <details className="duty-sync-manual">
                <summary>Указать IP-адрес <ChevronDown aria-hidden="true" size={15} /></summary>
                <AddressField value={address} onChange={setAddress} />
              </details>
              <button type="submit" className="duty-sync-button duty-sync-primary" disabled={Boolean(pending)}>Подключиться <ArrowRight size={17} aria-hidden="true" /></button>
            </form>
          ) : !connected && invite && (paired || pending === 'invite') ? (
            <div className="duty-sync-stack">
              <h3>Код сопряжения</h3>
              <p>Передайте код коллеге, которому хотите открыть доступ к графику.</p>
              <input ref={inviteInput} className="duty-sync-code" aria-label="Код сопряжения" type="text" readOnly value={invite} spellCheck={false} />
              <button type="button" className="duty-sync-button duty-sync-primary" onClick={copyInvite}><Copy size={17} aria-hidden="true" /> Скопировать код</button>
              {copyMessage && <p className="duty-sync-copy-message" role="status">{copyMessage}</p>}
              {localAddresses.length > 0 && (
                <p className="duty-sync-addresses">IP-адрес этого устройства <span>{localAddresses.join(' · ')}</span></p>
              )}
            </div>
          ) : paired || connected ? (
            <div className="duty-sync-stack">
              <h3>{status.peerName || 'Сопряжение настроено'}</h3>
              {statusTime && <p>Последний обмен <time dateTime={new Date(status.lastSync).toISOString()}>{statusTime}</time></p>}
              {!connected && (
                <>
                  {status.canShowInvite && <button type="button" className="duty-sync-button duty-sync-primary" onClick={showInvite} disabled={Boolean(pending)}><Copy size={17} aria-hidden="true" /> Показать код</button>}
                  <button type="button" className="duty-sync-button" onClick={() => search()} disabled={Boolean(pending) || phase === 'searching'}><RefreshCw size={17} aria-hidden="true" /> Повторить поиск</button>
                </>
              )}
            </div>
          ) : (
            <div className="duty-sync-stack">
              <h3>Связать два устройства</h3>
              <p>Создайте код на одном устройстве и введите его в приложении на втором.</p>
              <div className="duty-sync-stack duty-sync-choices">
                <button type="button" className="duty-sync-button duty-sync-primary" onClick={showInvite} disabled={Boolean(pending)}><Link2 size={17} aria-hidden="true" /> Создать код</button>
                <button type="button" className="duty-sync-button" onClick={() => changeView('join')} disabled={Boolean(pending)}>Ввести код <ArrowRight size={17} aria-hidden="true" /></button>
              </div>
            </div>
          )}

          {paired && !connected && (
            <details className="duty-sync-manual">
              <summary>Указать IP-адрес <ChevronDown aria-hidden="true" size={15} /></summary>
              <form className="duty-sync-stack" onSubmit={event => { event.preventDefault(); if (address.trim()) search(address.trim()); }}>
                <AddressField value={address} onChange={setAddress} required />
                <button type="submit" className="duty-sync-button" disabled={Boolean(pending)}>Искать по IP <ArrowRight size={17} aria-hidden="true" /></button>
              </form>
            </details>
          )}

          {paired && <button type="button" className="duty-sync-text duty-sync-disconnect" onClick={disconnect} disabled={Boolean(pending)}><Unlink2 size={16} aria-hidden="true" /> Разорвать пару</button>}
          {error && <p className="duty-sync-problem" role="alert">{error}</p>}
          {!error && details && <p className="duty-sync-feedback" role="status">{details}</p>}
          {connected && <p className="duty-sync-protected"><ShieldCheck size={17} aria-hidden="true" /> Защищённое соединение</p>}
        </div>
      </div>

      {conflicts.length > 0 && (
        <section className="duty-sync-conflicts" aria-labelledby="duty-sync-conflict-heading">
          <h3 id="duty-sync-conflict-heading"><GitMerge size={18} aria-hidden="true" /> Конфликты графика</h3>
          <p>На двух устройствах изменили одни и те же записи. Выберите, какие значения сохранить.</p>
          <ul>
            {conflicts.map(({ key, label, options }) => (
              <li key={key}>
                <span>{label}</span>
                <div role="group" aria-label={label}>
                  {options.map(({ value, label: option, source }) => (
                    <button
                      type="button"
                      className="duty-sync-button"
                      key={JSON.stringify(value)}
                      aria-label={option}
                      aria-description={source || undefined}
                      disabled={Boolean(pending)}
                      onClick={() => run('resolve', () => onResolve(key, value), 'Не удалось сохранить выбранное значение.')}
                    >
                      <span className="duty-sync-choice">
                        {source && <small>{source}</small>}
                        <span>{option}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </dialog>
  );
}
