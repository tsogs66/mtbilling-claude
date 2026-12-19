import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  BookOpen, HelpCircle, Keyboard, MonitorSmartphone, Layers,
} from 'lucide-react';
import Layout from '../components/Layout';
import { Card, InfoButton, PageHeader, SearchInput } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import {
  APP_VERSION, BRAND_SHORT, BRAND_TAGLINE, PRODUCT_CREDIT, PRODUCT_NAME,
} from '../branding';
import {
  HELP_SECTIONS,
  topicMatchesQuery,
  topicVisible,
  type HelpSection,
  type HelpTopic,
} from '../helpContent';

function sectionAnchor(title: string) {
  return `section-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
}

function TopicCard({
  topic,
  highlighted,
}: {
  topic: HelpTopic;
  highlighted: boolean;
}) {
  return (
    <article
      id={topic.id}
      className={[
        'help-topic card p-4 md:p-5 scroll-mt-4 transition-shadow duration-500',
        highlighted ? 'is-highlighted' : '',
      ].join(' ')}
    >
      <div className="flex items-start justify-between gap-2 mb-2">
        <h3 className="font-display text-base font-bold text-slate-900 tracking-tight">
          {topic.title}
        </h3>
        <InfoButton title={topic.title} helpTopic={topic.id} label={`About ${topic.title}`}>
          <p>{topic.what}</p>
        </InfoButton>
      </div>
      <p className="text-sm text-slate-600 leading-relaxed">
        <span className="font-semibold text-slate-800">What it does. </span>
        {topic.what}
      </p>
      <div className="mt-3">
        <div className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">How to use</div>
        <ul className="list-disc pl-5 space-y-1.5 text-sm text-slate-600 leading-relaxed">
          {topic.how.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ul>
      </div>
      {topic.modulePath ? (
        <Link
          to={topic.modulePath}
          className="inline-flex items-center mt-3 text-sm font-semibold text-brand-600 hover:text-brand-700"
        >
          Open {topic.title} →
        </Link>
      ) : null}
    </article>
  );
}

export default function Help() {
  const { canAccess } = useAuth();
  const location = useLocation();
  const [query, setQuery] = useState('');
  const [highlightId, setHighlightId] = useState('');
  const [missingHash, setMissingHash] = useState('');

  const visibleSections = useMemo(() => {
    return HELP_SECTIONS.map((section) => ({
      ...section,
      topics: section.topics.filter(
        (topic) => topicVisible(topic, canAccess) && topicMatchesQuery(topic, section.title, query)
      ),
    })).filter((section) => section.topics.length > 0);
  }, [canAccess, query]);

  const aboutVisible = topicMatchesQuery(
    {
      id: 'about',
      title: 'About',
      what: `${PRODUCT_NAME} ${PRODUCT_CREDIT} architecture stack keyboard shortcuts Android`,
      how: ['Ctrl K Command Center', 'Android app', BRAND_TAGLINE],
      keywords: ['about', 'version', 'stack', 'shortcuts'],
    },
    'About',
    query
  );

  useEffect(() => {
    const raw = decodeURIComponent(location.hash.replace(/^#/, '')).trim();
    if (!raw) {
      setMissingHash('');
      return;
    }

    const permitted = HELP_SECTIONS.flatMap((s) => s.topics).find((t) => t.id === raw);
    if (raw !== 'about' && permitted && !topicVisible(permitted, canAccess)) {
      setMissingHash(raw);
      return;
    }
    if (raw !== 'about' && !permitted && !document.getElementById(raw)) {
      setMissingHash(raw);
      return;
    }

    setMissingHash('');
    setQuery((current) => (current ? '' : current));

    const scrollTo = () => {
      const el = document.getElementById(raw);
      if (!el) return false;
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
      setHighlightId(raw);
      return true;
    };

    let tries = 0;
    const tick = () => {
      if (scrollTo() || tries >= 12) return;
      tries += 1;
      window.setTimeout(tick, 50);
    };
    const id = window.requestAnimationFrame(tick);
    const clear = window.setTimeout(() => setHighlightId(''), 2600);
    return () => {
      window.cancelAnimationFrame(id);
      window.clearTimeout(clear);
    };
  }, [location.hash, canAccess]);

  const jump = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  };

  return (
    <Layout title="Help & About">
      <PageHeader
        title="Help & About"
        description="Guides for the modules your role can open, plus product notes and keyboard shortcuts."
        icon={HelpCircle}
        actions={
          <InfoButton title="Using this page" label="How to use Help">
            <p>Search filters modules and topics as you type. Staff only see guides for menus they can open.</p>
            <p className="mt-2">On a phone, (i) buttons open a bottom sheet. On desktop they open a small popover.</p>
          </InfoButton>
        }
      />

      <div className="mb-4 flex items-center gap-2">
        <SearchInput
          fluid
          value={query}
          onChange={setQuery}
          placeholder="Search modules and topics…"
          className="md:max-w-md"
        />
      </div>

      {missingHash ? (
        <div className="mb-4 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
          No guide is available for <span className="font-mono">#{missingHash}</span> with your current role.
        </div>
      ) : null}

      <div className="lg:hidden mb-4 -mx-1 px-1 overflow-x-auto">
        <div className="flex gap-1.5 min-w-max pb-1">
          {visibleSections.map((section) => (
            <button
              key={section.title}
              type="button"
              className="shrink-0 rounded-full bg-white border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:border-brand-300 hover:text-brand-700"
              onClick={() => jump(sectionAnchor(section.title))}
            >
              {section.title}
            </button>
          ))}
          {aboutVisible ? (
            <button
              type="button"
              className="shrink-0 rounded-full bg-white border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:border-brand-300 hover:text-brand-700"
              onClick={() => jump('about')}
            >
              About
            </button>
          ) : null}
        </div>
      </div>

      <div className="lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-6 lg:items-start">
        <aside className="hidden lg:block sticky top-4">
          <nav className="card p-0" aria-label="Help categories">
            <div className="p-3 space-y-3 max-h-[calc(100dvh-12rem)] overflow-y-auto">
              {visibleSections.map((section) => (
                <SectionToc key={section.title} section={section} onJump={jump} />
              ))}
              {aboutVisible ? (
                <button
                  type="button"
                  className="w-full text-left text-sm font-semibold text-slate-700 hover:text-brand-700 px-2 py-1.5 rounded-lg hover:bg-slate-500/15"
                  onClick={() => jump('about')}
                >
                  About
                </button>
              ) : null}
            </div>
          </nav>
        </aside>

        <div className="space-y-8 min-w-0">
          {visibleSections.length === 0 && !aboutVisible ? (
            <Card>
              <p className="text-sm text-slate-500">No guides match that search.</p>
            </Card>
          ) : null}

          {visibleSections.map((section) => {
            const Icon = section.icon;
            return (
              <section key={section.title} id={sectionAnchor(section.title)} className="scroll-mt-4">
                <div className="flex items-center gap-2 mb-3">
                  <span className="flex items-center justify-center w-8 h-8 rounded-lg bg-brand-50 text-brand-500">
                    <Icon size={16} />
                  </span>
                  <h2 className="font-display text-lg font-bold text-slate-900 tracking-tight">{section.title}</h2>
                </div>
                <div className="space-y-3">
                  {section.topics.map((topic) => (
                    <TopicCard
                      key={topic.id}
                      topic={topic}
                      highlighted={highlightId === topic.id}
                    />
                  ))}
                </div>
              </section>
            );
          })}

          {aboutVisible ? (
            <section id="about" className={`help-topic card p-4 md:p-5 scroll-mt-4 ${highlightId === 'about' ? 'is-highlighted' : ''}`}>
              <div className="flex items-center gap-2 mb-3">
                <span className="flex items-center justify-center w-8 h-8 rounded-lg bg-brand-50 text-brand-500">
                  <BookOpen size={16} />
                </span>
                <h2 className="font-display text-lg font-bold text-slate-900 tracking-tight">About</h2>
              </div>
              <p className="text-sm text-slate-700">
                <span className="font-semibold">{PRODUCT_NAME}</span>
                <span className="text-slate-500"> · version {APP_VERSION}</span>
              </p>
              <p className="text-sm text-slate-500 mt-1">{PRODUCT_CREDIT}</p>
              <p className="text-sm text-slate-500 mt-1">{BRAND_SHORT} — {BRAND_TAGLINE}</p>

              <div className="mt-4 grid gap-3 md:grid-cols-2">
                <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 mb-1.5">
                    <Layers size={15} className="text-brand-500" />
                    Architecture
                  </div>
                  <ul className="text-sm text-slate-600 space-y-1 leading-relaxed">
                    <li>React 18 + Vite + TypeScript + Tailwind staff UI</li>
                    <li>Express API (TypeScript via tsx), JWT sessions</li>
                    <li>SQLite via better-sqlite3, auto-created on first boot</li>
                    <li>MikroTik RouterOS API with database fallback when a router is offline</li>
                  </ul>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 mb-1.5">
                    <Keyboard size={15} className="text-brand-500" />
                    Keyboard shortcuts
                  </div>
                  <ul className="text-sm text-slate-600 space-y-1 leading-relaxed">
                    <li><kbd className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-xs font-mono">Ctrl</kbd>/<kbd className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-xs font-mono">Cmd</kbd>+<kbd className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-xs font-mono">K</kbd> — Command Center palette</li>
                    <li><kbd className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-xs font-mono">/</kbd> — focus Command Center search</li>
                    <li><kbd className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-xs font-mono">Esc</kbd> — close palettes, popovers, and sheets</li>
                  </ul>
                </div>
              </div>

              <div className="mt-3 rounded-xl bg-slate-50 border border-slate-100 p-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 mb-1.5">
                  <MonitorSmartphone size={15} className="text-brand-500" />
                  Mobile & Android
                </div>
                <ul className="text-sm text-slate-600 space-y-1 leading-relaxed list-disc pl-5">
                  <li>The phone layout uses a bottom tab bar; Help & About is in More → System.</li>
                  <li>The staff Android app is a Capacitor shell around this same UI. On first launch it asks for the panel URL.</li>
                  <li>The Android hardware back button closes (i) sheets and other overlays before leaving the page.</li>
                  <li>The subscriber portal app is a separate build and does not include this staff Help page.</li>
                </ul>
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </Layout>
  );
}

function SectionToc({
  section,
  onJump,
}: {
  section: HelpSection;
  onJump: (id: string) => void;
}) {
  const Icon = section.icon;
  return (
    <div>
      <button
        type="button"
        className="w-full flex items-center gap-2 text-left text-[11px] font-bold uppercase tracking-wider text-slate-400 hover:text-slate-200 px-2 py-1"
        onClick={() => onJump(sectionAnchor(section.title))}
      >
        <Icon size={12} />
        {section.title}
      </button>
      <ul className="mt-0.5">
        {section.topics.map((topic) => (
          <li key={topic.id}>
            <button
              type="button"
              className="w-full text-left text-sm text-slate-600 hover:text-brand-700 px-2 py-1 rounded-lg hover:bg-slate-500/15"
              onClick={() => onJump(topic.id)}
            >
              {topic.title}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
