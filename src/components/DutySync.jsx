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

function AddressOptions({ children }) {
  return (
    <details className="duty-sync-manual">
      <summary>Указать IP-адрес <ChevronDown aria-hidden="true" size={15} /></summary>
      {children}
    </details>
  );
}

function usePairingDraft(api, run, setError) {
  const codeInput = useRef(null);
  const [view, setView] = useState('overview');
  const [code, setCode] = useState('');
  const [address, setAddress] = useState('');

  useEffect(() => {
    if (view === 'join') codeInput.current?.focus();
  }, [view]);

  function changeView(next) {
    setView(next);
    setError('');
    setAddress('');
  }

  function returnToOverview() {
    setAddress('');
    setView('overview');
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
      returnToOverview();
    }, 'Не удалось подключиться. Проверьте код и адрес второго устройства.');
  }

  function search(manualAddress) {
    run('search', async () => {
      await api.search(manualAddress);
      returnToOverview();
    }, 'Не удалось запустить поиск. Проверьте локальное подключение.');
  }

  return { view, setView, codeInput, code, setCode, address, setAddress, changeView, returnToOverview, submitJoin, search };
}

function usePairingInvitation(api, run, setView) {
  const input = useRef(null);
  const [code, setCode] = useState('');
  const [copyMessage, setCopyMessage] = useState('');

  function show() {
    run('invite', async () => {
      const received = await api.createInvite();
      if (typeof received !== 'string' || !received) throw new Error('Не удалось получить код сопряжения.');
      setCode(received);
      setCopyMessage('');
      setView('overview');
    }, 'Не удалось создать код сопряжения.');
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopyMessage('Код скопирован.');
    } catch {
      input.current?.focus();
      input.current?.select();
      setCopyMessage('Код выделен. Выберите «Копировать».');
    }
  }

  function clear() {
    setCode('');
    setCopyMessage('');
  }

  return { code, input, copyMessage, show, copy, clear };
}

function JoinDeviceForm({ draft, busy }) {
  return (
    <form className="duty-sync-stack" onSubmit={draft.submitJoin}>
      <button type="button" className="duty-sync-text" onClick={() => draft.changeView('overview')} disabled={busy}>
        <ArrowLeft aria-hidden="true" size={16} /> Назад
      </button>
      <h3>Подключение к устройству</h3>
      <label className="duty-sync-field">
        <span>Код сопряжения</span>
        <input ref={draft.codeInput} type="text" spellCheck={false} autoComplete="off" maxLength={128}
          aria-describedby="duty-pairing-code-hint"
          placeholder="Введите или вставьте код" value={draft.code}
          onChange={event => draft.setCode(event.target.value)} required />
      </label>
      <p id="duty-pairing-code-hint">Короткий код можно ввести без дефисов и строчными буквами.</p>
      <AddressOptions>
        <AddressField value={draft.address} onChange={draft.setAddress} />
      </AddressOptions>
      <button type="submit" className="duty-sync-button duty-sync-primary" disabled={busy}>
        Подключиться <ArrowRight size={17} aria-hidden="true" />
      </button>
    </form>
  );
}

function InvitationCode({ invitation, addresses }) {
  const localAddresses = Array.isArray(addresses) ? addresses : [];
  return (
    <div className="duty-sync-stack">
      <h3>Код сопряжения</h3>
      <p>{invitation.code.startsWith('DC1-') ? 'Введите этот код на втором устройстве.' : 'Введите на втором устройстве пять групп по пять знаков.'}</p>
      <input ref={invitation.input} className="duty-sync-code" aria-label="Код сопряжения"
        type="text" readOnly value={invitation.code} spellCheck={false} />
      <button type="button" className="duty-sync-button duty-sync-primary" onClick={invitation.copy}>
        <Copy size={17} aria-hidden="true" /> Скопировать код
      </button>
      {invitation.copyMessage && <p className="duty-sync-copy-message" role="status">{invitation.copyMessage}</p>}
      {localAddresses.length > 0 && (
        <p className="duty-sync-addresses">IP-адрес этого устройства <span>{localAddresses.join(' · ')}</span></p>
      )}
    </div>
  );
}

function PairedDevice({ status, phase, busy, onShowInvite, onSearch }) {
  const statusTime = Number.isFinite(status.lastSync) && status.lastSync > 0
    ? syncTime.format(status.lastSync)
    : '';
  return (
    <div className="duty-sync-stack">
      <h3>{status.peerName || 'Сопряжение настроено'}</h3>
      {statusTime && <p>Последний обмен <time dateTime={new Date(status.lastSync).toISOString()}>{statusTime}</time></p>}
      {phase !== 'connected' && (
        <>
          {status.canShowInvite && (
            <button type="button" className="duty-sync-button duty-sync-primary" onClick={onShowInvite} disabled={busy}>
              <Copy size={17} aria-hidden="true" /> Показать код
            </button>
          )}
          <button type="button" className="duty-sync-button" onClick={() => onSearch()} disabled={busy || phase === 'searching'}>
            <RefreshCw size={17} aria-hidden="true" /> Повторить поиск
          </button>
        </>
      )}
    </div>
  );
}

function PairingOverview({ status, phase, pending, invitation, onJoin, onSearch }) {
  const connected = phase === 'connected';
  const busy = Boolean(pending);
  const invitationActive = status.paired || pending === 'invite';
  if (!connected && invitation.code && invitationActive) {
    return <InvitationCode invitation={invitation} addresses={status.addresses} />;
  }
  if (status.paired || connected) {
    return <PairedDevice status={status} phase={phase} busy={busy} onShowInvite={invitation.show} onSearch={onSearch} />;
  }
  return (
    <div className="duty-sync-stack">
      <h3>Связать два устройства</h3>
      <p>Создайте код на одном устройстве и введите его в приложении на втором.</p>
      <div className="duty-sync-stack duty-sync-choices">
        <button type="button" className="duty-sync-button duty-sync-primary" onClick={invitation.show} disabled={busy}>
          <Link2 size={17} aria-hidden="true" /> Создать код
        </button>
        <button type="button" className="duty-sync-button" onClick={onJoin} disabled={busy}>
          Ввести код <ArrowRight size={17} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function SearchByAddress({ address, onChange, onSearch, busy }) {
  function submit(event) {
    event.preventDefault();
    const entered = address.trim();
    if (entered) onSearch(entered);
  }

  return (
    <AddressOptions>
      <form className="duty-sync-stack" onSubmit={submit}>
        <AddressField value={address} onChange={onChange} required />
        <button type="submit" className="duty-sync-button" disabled={busy}>
          Искать по IP <ArrowRight size={17} aria-hidden="true" />
        </button>
      </form>
    </AddressOptions>
  );
}

function PairingControls({ api, status, phase, pending, error, setError, run }) {
  const draft = usePairingDraft(api, run, setError);
  const invitation = usePairingInvitation(api, run, draft.setView);
  const paired = Boolean(status.paired);
  const connected = phase === 'connected';
  const busy = Boolean(pending);
  const details = messageInRussian(status.message);

  function disconnect() {
    run('disconnect', async () => {
      await api.disconnect();
      invitation.clear();
      draft.returnToOverview();
    }, 'Не удалось разорвать пару.');
  }

  return (
    <div className="duty-sync-controls">
      {draft.view === 'join' && !paired
        ? <JoinDeviceForm draft={draft} busy={busy} />
        : <PairingOverview status={status} phase={phase} pending={pending} invitation={invitation}
            onJoin={() => draft.changeView('join')} onSearch={draft.search} />}
      {paired && !connected && (
        <SearchByAddress address={draft.address} onChange={draft.setAddress} onSearch={draft.search} busy={busy} />
      )}
      {paired && (
        <button type="button" className="duty-sync-text duty-sync-disconnect" onClick={disconnect} disabled={busy}>
          <Unlink2 size={16} aria-hidden="true" /> Разорвать пару
        </button>
      )}
      {error && <p className="duty-sync-problem" role="alert">{error}</p>}
      {!error && details && <p className="duty-sync-feedback" role="status">{details}</p>}
      {connected && <p className="duty-sync-protected"><ShieldCheck size={17} aria-hidden="true" /> Защищённое соединение</p>}
    </div>
  );
}

function ConflictChoices({ conflicts, onChoose, busy }) {
  if (!conflicts.length) return null;
  return (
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
                  disabled={busy}
                  onClick={() => onChoose(key, value)}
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
  );
}

function connectionPhase(state, pending) {
  if (['search', 'join', 'invite'].includes(pending)) return 'searching';
  return Object.hasOwn(connectionStates, state) ? state : 'idle';
}

export function DutySync({ api, status = {}, onClose, conflicts = [], onResolve, mobile = false }) {
  const dialogRef = useRef(null);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const phase = connectionPhase(status.state, pending);

  useEffect(() => {
    const dialog = dialogRef.current;
    const opener = document.activeElement;
    dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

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

  function choose(key, value) {
    run('resolve', () => onResolve(key, value), 'Не удалось сохранить выбранное значение.');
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
        <PairingControls api={api} status={status} phase={phase} pending={pending}
          error={error} setError={setError} run={run} />
      </div>

      <ConflictChoices conflicts={conflicts} onChoose={choose} busy={Boolean(pending)} />
    </dialog>
  );
}
