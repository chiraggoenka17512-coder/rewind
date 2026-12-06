import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronDown } from 'lucide-react';
import type { KernelSnapshot } from '../server/types';
import { AuthPage } from './components/AuthPage';
import { BranchesMergePanel } from './components/BranchesMergePanel';
import { ConnectAgentView } from './components/ConnectAgentView';
import type { ConsoleView } from './components/ConsoleSidebar';
import { DeviceLinkPage } from './components/DeviceLinkPage';
import { IcyAmbientBackdrop } from './components/IcyAmbientBackdrop';
import { LandingPage } from './components/LandingPage';
import { MonitoringConsole } from './components/MonitoringConsole';
import { SettingsView } from './components/SettingsView';
import { LIVE_SESSION_ID, useRewindStore, type AppMode } from './store/useRewindStore';
import { parseAppRoute } from './utils/rewindRouting';

function routeToPath(mode: AppMode, clientKey?: string): string {
  if (mode === 'console') return '/app';
  if (mode === 'login') return '/login';
  if (mode === 'signup') return '/signup';
  if (mode === 'link') {
    const c = encodeURIComponent(clientKey || 'antigravity');
    return `/link?client=${c}`;
  }
  return '/';
}

export default function App() {
  const mode = useRewindStore((s) => s.mode);
  const activeConsoleView = useRewindStore((s) => s.activeConsoleView);
  const linkClientKey = useRewindStore((s) => s.linkClientKey);
  const sampleSessions = useRewindStore((s) => s.sampleSessions);
  const liveSnapshot = useRewindStore((s) => s.liveSnapshot);
  const activeSessionId = useRewindStore((s) => s.activeSessionId);
  const selectedTxBySession = useRewindStore((s) => s.selectedTxBySession);
  const rules = useRewindStore((s) => s.rules);
  const selectedClient = useRewindStore((s) => s.selectedClient);
  const user = useRewindStore((s) => s.user);
  const mcpToken = useRewindStore((s) => s.mcpToken);

  const [authChecked, setAuthChecked] = useState(false);
  const [traceMenuOpen, setTraceMenuOpen] = useState(false);
  const traceMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!traceMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (traceMenuRef.current && !traceMenuRef.current.contains(e.target as Node)) {
        setTraceMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [traceMenuOpen]);

  const setMode = useRewindStore((s) => s.setMode);
  const setActiveConsoleView = useRewindStore((s) => s.setActiveConsoleView);
  const setActiveSessionId = useRewindStore((s) => s.setActiveSessionId);
  const selectTransaction = useRewindStore((s) => s.selectTransaction);
  const setLiveSnapshot = useRewindStore((s) => s.setLiveSnapshot);
  const hydrateLiveState = useRewindStore((s) => s.hydrateLiveState);
  const simulateRogueAgent = useRewindStore((s) => s.simulateRogueAgent);
  const resetActiveSession = useRewindStore((s) => s.resetActiveSession);
  const toggleRule = useRewindStore((s) => s.toggleRule);
  const setSelectedClient = useRewindStore((s) => s.setSelectedClient);
  const setAuthSession = useRewindStore((s) => s.setAuthSession);
  const getAllSessions = useRewindStore((s) => s.getAllSessions);

  useEffect(() => {
    const applyCurrentUrl = () => {
      const parsed = parseAppRoute(window.location.pathname, window.location.search);
      if (parsed.page === 'link') {
        setMode('link', { clientKey: parsed.clientKey, deviceCode: parsed.deviceCode });
      } else {
        setMode(parsed.page);
      }
    };
    applyCurrentUrl();
    window.addEventListener('popstate', applyCurrentUrl);
    return () => window.removeEventListener('popstate', applyCurrentUrl);
  }, [setMode]);

  const navigate = useCallback(
    (nextMode: AppMode, opts?: { clientKey?: string }) => {
      const targetPath = routeToPath(nextMode, opts?.clientKey);
      if (`${window.location.pathname}${window.location.search}` !== targetPath) {
        window.history.pushState({}, '', targetPath);
      }
      if (nextMode === 'landing') {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
      setMode(nextMode, opts);
    },
    [setMode],
  );

  // Hydrate authenticated session from HttpOnly cookie (never auto-logs in)
  useEffect(() => {
    let active = true;
    fetch('/api/auth/session')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active) return;
        setAuthSession(data?.user ?? null, data?.mcpToken ?? null);
        setAuthChecked(true);
      })
      .catch(() => {
        if (!active) return;
        setAuthSession(null, null);
        setAuthChecked(true);
      });
    return () => {
      active = false;
    };
  }, [setAuthSession]);

  // Require real session before entering /app
  useEffect(() => {
    if (authChecked && mode === 'console' && !user) {
      navigate('login');
    }
  }, [authChecked, mode, user, navigate]);

  // Hydrate tenant runtime state & subscribe to live SSE only when signed in
  useEffect(() => {
    if (!user) {
      setLiveSnapshot(null);
      return;
    }
    void hydrateLiveState();
    const es = new EventSource('/api/events');
    const handleSnapshot = (event: MessageEvent) => {
      try {
        const parsed = JSON.parse(event.data) as KernelSnapshot;
        if (parsed && Array.isArray(parsed.checkpoints)) {
          setLiveSnapshot(parsed);
        }
      } catch {
        // Ignore keepalive comments
      }
    };
    es.addEventListener('snapshot', handleSnapshot as EventListener);
    es.onmessage = handleSnapshot;
    return () => {
      es.close();
    };
  }, [user, hydrateLiveState, setLiveSnapshot]);

  const allSessions = useMemo(() => {
    void sampleSessions;
    void liveSnapshot;
    return getAllSessions();
  }, [sampleSessions, liveSnapshot, getAllSessions]);

  const activeSession = useMemo(() => {
    return allSessions.find((s) => s.id === activeSessionId) ?? allSessions[0];
  }, [allSessions, activeSessionId]);

  const selectedTxId = useMemo(() => {
    const stored = selectedTxBySession[activeSession.id];
    if (stored && activeSession.transactions.some((t) => t.id === stored)) {
      return stored;
    }
    return activeSession.transactions[activeSession.transactions.length - 1]?.id ?? '';
  }, [activeSession, selectedTxBySession]);

  // J / K / Arrow keyboard navigation in Monitor
  useEffect(() => {
    if (mode !== 'console' || activeConsoleView !== 'monitor') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const idx = activeSession.transactions.findIndex((t) => t.id === selectedTxId);
      if (idx < 0) return;

      if (e.key === 'j' || e.key === 'ArrowRight') {
        const next =
          activeSession.transactions[Math.min(activeSession.transactions.length - 1, idx + 1)];
        if (next && next.id !== selectedTxId) {
          e.preventDefault();
          selectTransaction(next.id);
        }
      } else if (e.key === 'k' || e.key === 'ArrowLeft') {
        const prev = activeSession.transactions[Math.max(0, idx - 1)];
        if (prev && prev.id !== selectedTxId) {
          e.preventDefault();
          selectTransaction(prev.id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, activeConsoleView, activeSession.transactions, selectedTxId, selectTransaction]);

  const handleEmailLogin = useCallback(
    async (email: string, password: string) => {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Invalid email or password.');
      setAuthSession(data.user ?? null, data.mcpToken ?? null);
      setActiveSessionId(LIVE_SESSION_ID);
      await hydrateLiveState();
    },
    [setAuthSession, setActiveSessionId, hydrateLiveState],
  );

  const handleEmailSignup = useCallback(
    async (name: string, email: string, password: string) => {
      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to create account.');
      setAuthSession(data.user ?? null, data.mcpToken ?? null);
      setActiveSessionId(LIVE_SESSION_ID);
      await hydrateLiveState();
    },
    [setAuthSession, setActiveSessionId, hydrateLiveState],
  );

  const handleSignOut = useCallback(async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    setAuthSession(null, null);
    setLiveSnapshot(null);
    setActiveSessionId(LIVE_SESSION_ID);
    setActiveConsoleView('monitor');
    navigate('landing');
  }, [setAuthSession, setLiveSnapshot, setActiveSessionId, setActiveConsoleView, navigate]);

  const handleRotateMcpToken = useCallback(async () => {
    const res = await fetch('/api/auth/mcp-token/rotate', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to rotate MCP token.');
    setAuthSession(data.user ?? user, data.mcpToken ?? null);
  }, [user, setAuthSession]);

  const handleClearLocalSnapshots = useCallback(async () => {
    await resetActiveSession();
  }, [resetActiveSession]);

  const consoleNavItems: Array<{ id: ConsoleView; label: string }> = [
    { id: 'monitor', label: 'Monitor' },
    { id: 'connect', label: 'Connect' },
    { id: 'branches', label: 'Branches' },
    { id: 'settings', label: 'Settings' },
  ];

  return (
    <div className="min-h-screen w-full bg-[#04060A] text-[#F4F8FF] relative">
      <AnimatePresence mode="wait">
        {mode === 'landing' && (
          <motion.div
            key="landing"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
            className="w-full"
          >
            <LandingPage
              onLaunchConsole={(initialView: 'monitor' | 'timeline' | 'connect' = 'monitor') => {
                if (!user) {
                  navigate('login');
                  return;
                }
                setActiveConsoleView(initialView === 'timeline' ? 'monitor' : initialView);
                setActiveSessionId(LIVE_SESSION_ID);
                navigate('console');
              }}
              onOpenAuth={(authMode) => navigate(authMode)}
              userEmail={user?.email ?? null}
            />
          </motion.div>
        )}

        {(mode === 'login' || mode === 'signup') && (
          <motion.div
            key="auth"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22 }}
            className="min-h-screen w-full"
          >
            <AuthPage
              initialMode={mode}
              onEmailLogin={async (email, password) => {
                await handleEmailLogin(email, password);
                setActiveConsoleView('monitor');
                setActiveSessionId(LIVE_SESSION_ID);
                navigate('console');
              }}
              onEmailSignup={async (name, email, password) => {
                await handleEmailSignup(name, email, password);
                setActiveConsoleView('monitor');
                setActiveSessionId(LIVE_SESSION_ID);
                navigate('console');
              }}
              onSwitchMode={(next) => navigate(next)}
              onGoHome={() => navigate('landing')}
            />
          </motion.div>
        )}

        {mode === 'link' && (
          <motion.div
            key="link"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22 }}
            className="min-h-screen w-full"
          >
            <DeviceLinkPage
              user={user}
              mcpToken={mcpToken}
              clientKey={linkClientKey}
              onEmailLogin={async (email, password) => {
                await handleEmailLogin(email, password);
                setActiveConsoleView('monitor');
                setActiveSessionId(LIVE_SESSION_ID);
                navigate('console');
              }}
              onEmailSignup={async (name, email, password) => {
                await handleEmailSignup(name, email, password);
                setActiveConsoleView('monitor');
                setActiveSessionId(LIVE_SESSION_ID);
                navigate('console');
              }}
              onRotateMcpToken={handleRotateMcpToken}
              onOpenConsole={() => {
                setActiveConsoleView('monitor');
                setActiveSessionId(LIVE_SESSION_ID);
                navigate('console');
              }}
              onGoHome={() => navigate('landing')}
            />
          </motion.div>
        )}

        {mode === 'console' && user && (
          <motion.div
            key="console"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
            className="relative h-screen w-full overflow-hidden flex flex-col bg-[#04060A]"
          >
            <IcyAmbientBackdrop />

            {/* Calm 4-Item Obsidian Glass Header */}
            <header className="sticky top-0 z-40 h-16 shrink-0 px-6 sm:px-8 border-b border-[#C3E4F2]/[0.14] bg-[#04060A]/85 backdrop-blur-md flex items-center justify-between gap-5">
              <div className="flex items-center gap-7 shrink-0">
                <button
                  type="button"
                  onClick={() => navigate('landing')}
                  className="font-display text-base font-bold tracking-[-0.02em] text-[#F4F8FF] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                >
                  Rewind
                </button>

                <nav
                  aria-label="Console views"
                  className="flex items-center gap-6 text-sm font-medium"
                >
                  {consoleNavItems.map((item) => {
                    const active = activeConsoleView === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setActiveConsoleView(item.id)}
                        className={`transition-colors cursor-pointer whitespace-nowrap ${
                          active
                            ? 'text-[#F4F8FF] font-semibold'
                            : 'text-[#94A3B8] hover:text-[#F4F8FF]'
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </nav>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                {activeConsoleView === 'monitor' && (
                  <div ref={traceMenuRef} className="relative hidden md:block shrink-0">
                    <button
                      type="button"
                      aria-haspopup="listbox"
                      aria-expanded={traceMenuOpen}
                      aria-label="Sample Traces"
                      onClick={() => setTraceMenuOpen((v) => !v)}
                      className="h-9 px-3 border border-[#C3E4F2]/[0.16] bg-[#070B12] hover:border-[#C3E4F2]/40 text-sm text-[#CBD5E1] hover:text-[#F4F8FF] inline-flex items-center gap-2 whitespace-nowrap cursor-pointer transition-colors"
                    >
                      <span className="max-w-[200px] truncate">{activeSession.label}</span>
                      <ChevronDown className="w-4 h-4 text-[#94A3B8] shrink-0" />
                    </button>

                    {traceMenuOpen && (
                      <div
                        role="listbox"
                        className="absolute right-0 mt-1.5 w-64 bg-[#070B12] border border-[#C3E4F2]/[0.18] shadow-xl py-1 z-50"
                      >
                        <button
                          type="button"
                          role="option"
                          aria-selected={activeSession.id === LIVE_SESSION_ID}
                          onClick={() => {
                            setActiveSessionId(LIVE_SESSION_ID);
                            setTraceMenuOpen(false);
                          }}
                          className={`w-full px-3.5 py-2 text-left text-sm cursor-pointer transition-colors ${
                            activeSession.id === LIVE_SESSION_ID
                              ? 'bg-[#04060A] text-[#F4F8FF] font-semibold'
                              : 'text-[#CBD5E1] hover:bg-[#04060A]/60'
                          }`}
                        >
                          Live MCP Stream
                        </button>
                        {sampleSessions.map((sess) => (
                          <button
                            key={sess.id}
                            type="button"
                            role="option"
                            aria-selected={activeSession.id === sess.id}
                            onClick={() => {
                              setActiveSessionId(sess.id);
                              setTraceMenuOpen(false);
                            }}
                            className={`w-full px-3.5 py-2 text-left text-sm cursor-pointer transition-colors ${
                              activeSession.id === sess.id
                                ? 'bg-[#04060A] text-[#F4F8FF] font-semibold'
                                : 'text-[#CBD5E1] hover:bg-[#04060A]/60'
                            }`}
                          >
                            {sess.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setActiveConsoleView('settings')}
                  className="hidden sm:inline-flex items-center h-9 px-3 border border-[#C3E4F2]/[0.14] bg-[#070B12] text-sm text-[#CBD5E1] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                >
                  {user.email}
                </button>
              </div>
            </header>

            <main className="relative z-10 flex-1 min-h-0 flex flex-col overflow-hidden">
              {activeConsoleView === 'monitor' && (
                <MonitoringConsole session={activeSession} selectedTxId={selectedTxId} />
              )}

              {activeConsoleView === 'connect' && (
                <div className="flex-1 min-h-0 overflow-y-auto">
                  <ConnectAgentView
                    selectedClient={selectedClient}
                    onSelectClient={setSelectedClient}
                    user={user}
                    mcpToken={mcpToken}
                    onRotateMcpToken={handleRotateMcpToken}
                    onOpenAuth={() => navigate('login')}
                    onSimulateSelfHealingRun={() => {
                      setActiveConsoleView('monitor');
                      void simulateRogueAgent();
                    }}
                  />
                </div>
              )}

              {activeConsoleView === 'branches' && (
                <div className="flex-1 min-h-0 overflow-y-auto">
                  <BranchesMergePanel snapshot={liveSnapshot} />
                </div>
              )}

              {activeConsoleView === 'settings' && (
                <div className="flex-1 min-h-0 overflow-y-auto">
                  <SettingsView
                    user={user}
                    mcpToken={mcpToken}
                    liveSnapshot={liveSnapshot}
                    rules={rules}
                    onToggleRule={toggleRule}
                    onTargetSwitched={(snap) => setLiveSnapshot(snap)}
                    onSignOut={handleSignOut}
                    onOpenLogin={() => navigate('login')}
                    onRotateMcpToken={handleRotateMcpToken}
                    onClearLocalSnapshots={handleClearLocalSnapshots}
                  />
                </div>
              )}
            </main>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
