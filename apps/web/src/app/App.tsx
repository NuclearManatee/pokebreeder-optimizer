import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import { APP_META } from '../config/app-meta';
import { createWebEngine } from '../infra/create-web-engine';
import { WorkerBreederEngine } from '../engine/workerBreederEngine';
import { brainStore, resolveR2BaseUrl, useBrainStore } from '../state/brainStore';
import { BRANDING } from '../config/branding';
import { resolveDeviceTier } from '../infra/tiering';
import { SessionProvider, useSession } from '../state/sessionStore';
import { overviewToScene } from '../engine/memory-overview';
import { buildGraphDrilldown } from '../lib/graph-drilldown';
import { useHotkeys } from './use-hotkeys';
import { MOBILE_QUERY, useMediaQuery } from './use-media-query';
import { useReducedMotion } from './use-reduced-motion';
import { readLocationRoute } from './router';
import { DECK_TABS, DECK_TAB_LABELS, MOBILE_TABS, MOBILE_TAB_LABELS, type DeckTab, type MobileTab } from './tabs';
import { CypherConsole } from '../components/eyes/CypherConsole';
import { EmptyState } from '../components/eyes/EmptyState';
import { GraphViewer, type GraphFocus } from '../components/eyes/GraphViewer';
import { GuidedTerminal } from '../components/eyes/GuidedTerminal';
import { ResultCards } from '../components/eyes/ResultCards';
import { DiagModal } from '../components/shell/DiagModal';
import { EyesRuntimeStatus } from '../components/shell/EyesRuntimeStatus';
import { FooterDisclaimer } from '../components/shell/FooterDisclaimer';
import { HardwareBay } from '../components/shell/HardwareBay';
import { HeaderBar } from '../components/shell/HeaderBar';
import { TabList } from '../components/shell/TabList';
import { SettingsStrip } from '../components/shell/SettingsStrip';
import { TerminalShell } from '../components/shell/TerminalShell';

function syncDiagUrl(open: boolean): void {
  try {
    const url = new URL(window.location.href);
    if (open) url.searchParams.set('diag', '1');
    else url.searchParams.delete('diag');
    window.history.replaceState(null, '', url);
  } catch {
    // History can be unavailable in sandboxed frames; the modal still works.
  }
}

const NOOP_SELECT = (): void => {};
const NOOP_ACTION = (): void => {};

function GraphPlaceholder({ message }: { message: string }): ReactNode {
  return (
    <div className="scope-grid flex min-h-48 items-center justify-center rounded-sm border-2 border-dashed border-scope-grid bg-scope-bg p-4 text-center">
      <p className="max-w-md font-mono text-xs text-scope-secondary">{message}</p>
    </div>
  );
}

function GraphPanel({ reducedMotion }: { reducedMotion: boolean }): ReactNode {
  const session = useSession();
  const brain = useBrainStore();
  const turn = session.turn;
  const paused = session.brainProfile.pauseGraphDuringInference || brain.inferring;
  const overview = session.memoryOverview;
  const presentation = session.graphPresentation;
  const solved = turn?.kind === 'solved' ? turn : null;
  const activePathId = session.activePathId ?? solved?.graph.activePathId ?? null;

  const drilldown = useMemo(
    () => (solved && overview ? buildGraphDrilldown(overview, solved.graph, activePathId) : null),
    [solved, overview, activePathId]
  );
  const focus = useMemo<GraphFocus | null>(
    () =>
      drilldown && presentation.mode === 'focus'
        ? { ...drilldown.focus, requestId: presentation.requestId }
        : null,
    [drilldown, presentation]
  );
  const overviewScene = useMemo(() => (overview ? overviewToScene(overview) : null), [overview]);

  if (!session.memAReady) {
    return <GraphPlaceholder message="MEMORY is ejected. Open MEMORY in MODULES to load the breeding graph." />;
  }

  if (!turn) {
    // Neutral MEMORY overview: shown after a manual load, while an ASK is
    // running (its previous result is cleared) and after an abort.
    if (overviewScene) {
      return (
        <GraphViewer
          scene={overviewScene}
          intent="breeding_plan"
          mode="overview"
          activePathId={null}
          reducedMotion={reducedMotion}
          onSelectPath={NOOP_SELECT}
          onAction={NOOP_ACTION}
        />
      );
    }
    return <GraphPlaceholder message="MEMORY is loaded. The overview is unavailable; run a query to explore the graph." />;
  }

  if (turn.kind === 'solved') {
    const cards = <ResultCards cards={turn.cards} activePathId={activePathId} onSelectPath={session.selectPath} />;

    if (drilldown && overviewScene) {
      if (focus) {
        const omitted = drilldown.omittedAlternatives;
        return (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 max-w-prose font-mono text-[11px] text-scope-secondary">
                <p>
                  Focused route: <span className="font-bold text-scope-text">{focus.title}</span>. Nodes tagged CONTEXT
                  are outside this route.
                </p>
                {drilldown.contextCondensed ? (
                  <p className="mt-1">Some MEMORY context links are condensed to keep the graph within 120 elements.</p>
                ) : null}
                {omitted > 0 ? (
                  <p className="mt-1">
                    {omitted} alternative route{omitted === 1 ? ' is' : 's are'} not drawn at this size. Select its card to
                    focus it.
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={session.returnToOverview}
                className="min-h-11 shrink-0 rounded-sm border-2 border-scope-grid bg-scope-bg px-3 font-mono text-xs font-bold text-scope-text hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-scope-text"
              >
                [ OVERVIEW ]
              </button>
            </div>
            <GraphViewer
              scene={drilldown.scene}
              intent={turn.solve.intent}
              paused={paused}
              activePathId={activePathId}
              focus={focus}
              reducedMotion={reducedMotion}
              onSelectPath={session.selectPath}
              onAction={session.applyAction}
            />
            {cards}
          </div>
        );
      }

      return (
        <div className="flex flex-col gap-3">
          <p className="font-mono text-[11px] text-scope-secondary">
            MEMORY overview. Select a ranked route card to focus its route on the overview.
          </p>
          <GraphViewer
            scene={overviewScene}
            intent="breeding_plan"
            mode="overview"
            activePathId={null}
            reducedMotion={reducedMotion}
            onSelectPath={NOOP_SELECT}
            onAction={NOOP_ACTION}
          />
          {cards}
        </div>
      );
    }

    return (
      <div className="flex flex-col gap-3">
        <GraphViewer
          scene={turn.graph}
          intent={turn.solve.intent}
          paused={paused}
          activePathId={activePathId}
          reducedMotion={reducedMotion}
          onSelectPath={session.selectPath}
          onAction={session.applyAction}
        />
        {cards}
      </div>
    );
  }

  if (turn.kind === 'empty') {
    return (
      <EmptyState
        scene={turn.graph}
        query={turn.query}
        solve={turn.solve}
        onAction={session.applyAction}
      />
    );
  }

  if (turn.kind === 'abstained') {
    return (
      <div role="status" className="rounded-sm border-2 border-status-warn bg-scope-bg p-3 font-mono text-xs text-scope-text">
        <p className="font-display font-bold text-status-warn">STATIC REFUSAL · {turn.reason}</p>
        <p className="mt-2">{turn.staticMessage}</p>
      </div>
    );
  }

  return (
    <div role="alert" className="rounded-sm border-2 border-status-error bg-scope-bg p-3 font-mono text-xs text-ink-light">
      <p className="font-display font-bold text-status-error">{turn.errorCode}</p>
      <p className="mt-1">{turn.message}</p>
    </div>
  );
}

function Workbench({ initialDiagOpen }: { initialDiagOpen: boolean }): ReactNode {
  const session = useSession();
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const { reducedMotion, toggleReducedMotion } = useReducedMotion();
  const [deckTab, setDeckTab] = useState<DeckTab>('graph');
  const [mobileTab, setMobileTab] = useState<MobileTab>('settings');
  const [diagOpen, setDiagOpen] = useState(initialDiagOpen);

  const tier = resolveDeviceTier(session.capabilities);

  const openDiag = useCallback(() => {
    setDiagOpen(true);
    syncDiagUrl(true);
  }, []);

  const closeDiag = useCallback(() => {
    setDiagOpen(false);
    syncDiagUrl(false);
  }, []);

  const bootMemory = useCallback(() => {
    // Boot-only MEMORY action (LOAD MEMORY in the Service Manual): no sample
    // query, no draft or SessionSettings change, no forced tab switch.
    void session.bootMemory();
  }, [session]);

  useHotkeys(
    useMemo(
      () => ({
        onFocusPrompt: () => document.getElementById('terminal-prompt')?.focus(),
        onEscape: () => {
          if (diagOpen) closeDiag();
          else if (session.status === 'solving') session.abort();
        },
      }),
      [closeDiag, diagOpen, session]
    )
  );

  useEffect(() => {
    const onOpenTab = (event: Event): void => {
      const detail = (event as CustomEvent<string>).detail;
      if (detail === 'guided') {
        setDeckTab('guided');
        setMobileTab('gui');
      } else if (detail === 'cypher') {
        setDeckTab('cypher');
        setMobileTab('gui');
      }
    };
    window.addEventListener('eyes:open-tab', onOpenTab);
    return () => window.removeEventListener('eyes:open-tab', onOpenTab);
  }, []);

  const turn = session.turn;
  const bootMs =
    turn && turn.kind !== 'error' && turn.trace
      ? turn.trace.timingsMs.compile + turn.trace.timingsMs.db + turn.trace.timingsMs.solve
      : undefined;
  const nodesVisited = turn && (turn.kind === 'solved' || turn.kind === 'empty') ? turn.graph.nodes.length : undefined;

  const mobilePanelClass = (tab: MobileTab): string =>
    isMobile && mobileTab !== tab ? 'hidden' : 'min-w-0';

  return (
    <div className="flex min-h-dvh flex-col bg-chassis-bg text-ink-light">
      <a className="skip-link" href="#main-workbench">
        Skip to main workbench
      </a>

      <HeaderBar
        onOpenDiag={openDiag}
      />

      {/* R2-B08b-4: storage mode / preflight warnings must never degrade silently. */}
      <EyesRuntimeStatus />

      {tier === 'SAFE_GUARD' ? (
        <div role="status" className="border-b-2 border-ink-border bg-status-warn px-4 py-2 font-mono text-[11px] font-bold text-ink-on-warn">
          SAFE_GUARD ACTIVE · Eyes, Guided Breeder and Cypher Console stay fully available; local Brain is disabled.
        </div>
      ) : null}

      {isMobile ? (
        <div className="sticky top-0 z-20 border-b-2 border-ink-border bg-chassis-surface px-2 py-1">
          <TabList
            tabs={MOBILE_TABS}
            labels={MOBILE_TAB_LABELS}
            active={mobileTab}
            onChange={(tab) => {
              setMobileTab(tab);
            }}
            idPrefix="mobile"
            ariaLabel="Workbench views"
            className="flex gap-1 overflow-x-auto"
          />
        </div>
      ) : null}

      <main
        id="main-workbench"
        className="flex flex-1 flex-col gap-3 p-3 lg:flex-row lg:items-start"
      >
        {/* Masonry-style desktop columns (plain flexbox for compatibility):
            each column flows independently, so CLI and GUI never share a row height. */}
        <div className="contents lg:flex lg:min-w-0 lg:w-[44%] lg:shrink-0 lg:flex-col lg:gap-3">
          <div
            id="panel-settings"
            role={isMobile ? 'tabpanel' : undefined}
            aria-labelledby={isMobile ? 'mobile-tab-settings' : undefined}
            className={`${mobilePanelClass('settings')} order-1`}
          >
            <SettingsStrip />
          </div>

          <div
            id="panel-terminal"
            role={isMobile ? 'tabpanel' : undefined}
            aria-labelledby={isMobile ? 'mobile-tab-terminal' : undefined}
            className={`${mobilePanelClass('terminal')} order-3`}
          >
            <TerminalShell />
          </div>
        </div>

        <div className="contents lg:flex lg:min-w-0 lg:flex-1 lg:flex-col lg:gap-3">
          <div
            id="panel-modules"
            role={isMobile ? 'tabpanel' : undefined}
            aria-labelledby={isMobile ? 'mobile-tab-modules' : undefined}
            className={`${mobilePanelClass('modules')} order-2`}
          >
            <HardwareBay
              onBootMemory={bootMemory}
              bootMs={bootMs}
              nodesVisited={nodesVisited}
              contractVersion={APP_META.contractVersion}
            />
          </div>

          <section
            id="panel-gui"
            role={isMobile ? 'tabpanel' : undefined}
            aria-labelledby={isMobile ? 'mobile-tab-gui' : undefined}
            aria-label={isMobile ? undefined : 'GUI workspace'}
            className={`${mobilePanelClass('gui')} order-4 flex min-w-0 flex-col gap-3`}
          >
            <div className="cel-frame flex min-w-0 flex-col gap-2 bg-deck-cobalt p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-display text-sm font-bold tracking-[0.12em] text-ink-light">
                  GUI
                </h2>
                <span className="font-mono text-[10px] text-ink-muted">{BRANDING.unitName}</span>
              </div>

              <TabList
                tabs={DECK_TABS}
                labels={DECK_TAB_LABELS}
                active={deckTab}
                onChange={setDeckTab}
                idPrefix="deck"
                ariaLabel="GUI surfaces"
              />

              <div
                id="panel-graph"
                role="tabpanel"
                aria-labelledby="deck-tab-graph"
                className={deckTab === 'graph' ? 'min-w-0' : 'hidden'}
              >
                <GraphPanel reducedMotion={reducedMotion} />
              </div>
              <div
                id="panel-guided"
                role="tabpanel"
                aria-labelledby="deck-tab-guided"
                className={deckTab === 'guided' ? 'min-w-0' : 'hidden'}
              >
                <GuidedTerminal />
              </div>
              <div
                id="panel-cypher"
                role="tabpanel"
                aria-labelledby="deck-tab-cypher"
                className={deckTab === 'cypher' ? 'min-w-0' : 'hidden'}
              >
                <CypherConsole />
              </div>
            </div>
          </section>
        </div>
      </main>

      <FooterDisclaimer />
      <DiagModal
        open={diagOpen}
        onClose={closeDiag}
        reducedMotion={reducedMotion}
        onToggleReducedMotion={toggleReducedMotion}
      />
    </div>
  );
}

export function App(): ReactNode {
  const [route] = useState(readLocationRoute);
  const engine = useMemo(() => {
    // `?r2=` (dev pilot origin) / runtime override keep the same build usable
    // against LOCAL-TEST-LAB; production only reads VITE_R2_PUBLIC_URL.
    const r2 = resolveR2BaseUrl();
    if (r2 && typeof Worker !== 'undefined') {
      return new WorkerBreederEngine({ r2BaseUrl: r2, brain: brainStore.createLlmPort() });
    }
    return createWebEngine();
  }, []);
  return (
    <SessionProvider engine={engine}>
      <Workbench initialDiagOpen={route.diag} />
    </SessionProvider>
  );
}
