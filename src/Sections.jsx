import { useEffect, useRef, useState } from 'react';
import { ArrowRight, CalendarDays, GitBranch } from 'lucide-react';
import App from './App.jsx';
import DutySection from './components/DutySection.jsx';
import { dutySyncApi } from './duty-sync-api.js';
import './sections.css';

const sections = [
  { id: 'navigator', title: 'ДЦ Навигатор', description: 'Пошаговая диагностика и панель индикации', Icon: GitBranch },
  { id: 'duty', title: 'График дежурств', description: 'Календарь смен и контакты сотрудников', Icon: CalendarDays },
];

function readSection() {
  return sections.find(({ id }) => window.location.hash === `#/${id}`)?.id ?? 'home';
}

function HomeScreen() {
  return (
    <main className="section-menu" aria-labelledby="section-menu-title">
      <div className="section-menu-inner">
        <h1 id="section-menu-title">Главное меню</h1>
        <nav className="section-tiles" aria-label="Разделы приложения">
          {sections.map(({ id, title, description, Icon }) => (
            <a key={id} href={`#/${id}`} className={`section-tile section-tile-${id}`} aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`}>
              <span className="section-tile-icon"><Icon size={28} aria-hidden="true" /></span>
              <div className="section-tile-text">
                <h2 id={`${id}-title`}>{title}</h2>
                <p id={`${id}-description`}>{description}</p>
              </div>
              <span className="section-tile-arrow"><ArrowRight size={20} aria-hidden="true" /></span>
            </a>
          ))}
        </nav>
      </div>
    </main>
  );
}

export default function Sections() {
  const [section, setSection] = useState(readSection);
  const api = dutySyncApi;
  const [dutyOpened, setDutyOpened] = useState(section === 'duty' || Boolean(api));
  const screenRef = useRef(null);

  useEffect(() => {
    function onHashChange() {
      const next = readSection();
      if (next === 'duty') setDutyOpened(true);
      setSection(next);
    }
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
    screenRef.current?.focus({ preventScroll: true });
  }, [section]);

  return (
    <div className="section-root" tabIndex={-1} ref={screenRef}>
      {section === 'home' && <HomeScreen />}
      {section === 'navigator' && <App />}
      {dutyOpened && <DutySection active={section === 'duty'} api={api} />}
    </div>
  );
}
