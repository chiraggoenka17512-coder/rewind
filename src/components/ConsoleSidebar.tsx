import {
  Activity,
  ArrowLeft,
  LogIn,
  Plug,
  Settings,
  Shield,
} from 'lucide-react';
import type { AccountUser } from '../../server/accountStore';
import type { ConsoleSession } from '../store/useRewindStore';

export type ConsoleView = 'monitor' | 'connect' | 'branches' | 'settings';

interface ConsoleSidebarProps {
  activeView: ConsoleView;
  onSelectView: (view: ConsoleView) => void;
  sessions: ConsoleSession[];
  activeSessionId: string;
  onSelectSession: (sessionId: string) => void;
  user: AccountUser | null;
  onGoHome: () => void;
  onOpenLogin: () => void;
  onCloseMobile?: () => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[parts.length - 1][0] ?? ''}`.toUpperCase();
}

export function ConsoleSidebar({
  activeView,
  onSelectView,
  sessions,
  activeSessionId,
  onSelectSession,
  user,
  onGoHome,
  onOpenLogin,
  onCloseMobile,
}: ConsoleSidebarProps) {
  const navItems: { id: ConsoleView; label: string; icon: typeof Activity }[] = [
    { id: 'monitor', label: 'Monitor', icon: Activity },
    { id: 'connect', label: 'Connect', icon: Plug },
    { id: 'branches', label: 'Branches', icon: Shield },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const handleNav = (view: ConsoleView) => {
    onSelectView(view);
    onCloseMobile?.();
  };

  const handleSession = (id: string) => {
    onSelectSession(id);
    onSelectView('monitor');
    onCloseMobile?.();
  };

  return (
    <aside className="w-[232px] shrink-0 h-full bg-zinc-950/60 backdrop-blur-sm border-r border-white/[0.08] flex flex-col">
      {/* Top Header (56px): ← Home · RW REWIND */}
      <div className="h-[56px] px-3.5 border-b border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
        <button
          type="button"
          onClick={onGoHome}
          className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#94A3B8] hover:text-[#F5F0E6] transition-colors cursor-pointer whitespace-nowrap"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Home</span>
        </button>

        <div className="inline-flex items-center gap-2 shrink-0">
          <span
            aria-hidden="true"
            className="w-5 h-5 rounded-[4px] bg-[#111114] border border-white/[0.12] flex items-center justify-center font-mono text-[10px] font-semibold text-[#F97316]"
          >
            RW
          </span>
          <span className="font-mono text-[12px] font-semibold tracking-[0.12em] text-[#F5F0E6]">
            REWIND
          </span>
        </div>
      </div>

      {/* Primary Navigation + Sessions */}
      <div className="flex-1 overflow-y-auto py-4">
        <nav aria-label="Console navigation" className="px-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNav(item.id)}
                className={`relative w-full flex items-center gap-2.5 px-3 py-2 text-[13px] transition-colors cursor-pointer text-left whitespace-nowrap ${
                  isActive
                    ? 'bg-[#16161B] text-[#F5F0E6] font-medium'
                    : 'text-[#94A3B8] hover:bg-[#121217] hover:text-[#F5F0E6]'
                }`}
              >
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-1.5 bottom-1.5 w-[2px] bg-[#F97316]"
                  />
                )}
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive ? 'text-[#F97316]' : 'text-[#64748B]'
                  }`}
                  strokeWidth={1.75}
                />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Sessions List */}
        <div className="mt-6 px-3">
          <div className="px-2.5 mb-2 font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-[#64748B]">
            SESSIONS
          </div>
          <div className="space-y-1">
            {sessions.map((session) => {
              const isSelected = activeView === 'monitor' && activeSessionId === session.id;
              const hasGhosted = session.transactions.some((tx) => tx.status === 'GHOSTED');

              return (
                <button
                  key={session.id}
                  type="button"
                  onClick={() => handleSession(session.id)}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 text-[13px] transition-colors cursor-pointer text-left ${
                    isSelected
                      ? 'bg-[#16161B] text-[#F5F0E6] font-medium'
                      : 'text-[#94A3B8] hover:bg-[#121217] hover:text-[#F5F0E6]'
                  }`}
                >
                  <span className="truncate">{session.label}</span>
                  {hasGhosted ? (
                    <span
                      title="Ghosted action intercepted"
                      className="w-2 h-2 rounded-full bg-[#F97316] shrink-0"
                    />
                  ) : (
                    <span
                      title="All checkpoints committed"
                      className="w-2 h-2 rounded-full bg-[#10B981] shrink-0"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Bottom User Account & Status Footer */}
      <div className="mt-auto p-3 border-t border-white/[0.08] space-y-2.5 shrink-0">
        {user ? (
          <button
            type="button"
            onClick={() => handleNav('settings')}
            className="w-full flex items-center gap-2.5 p-1.5 hover:bg-[#16161B] transition-colors cursor-pointer text-left"
          >
            <span className="w-8 h-8 bg-[#18181F] border border-white/[0.1] flex items-center justify-center font-mono text-[11px] font-semibold text-[#F5F0E6] shrink-0">
              {getInitials(user.name)}
            </span>
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[#F5F0E6] truncate">
                {user.name}
              </div>
              <div className="text-[11px] text-[#94A3B8] truncate">{user.email}</div>
            </div>
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenLogin}
            className="w-full flex items-center justify-between gap-2 px-3 py-2 bg-[#141418] hover:bg-[#1C1C22] border border-white/[0.08] text-[13px] font-medium text-[#F5F0E6] transition-colors cursor-pointer"
          >
            <span>Guest · Sign In</span>
            <LogIn className="w-3.5 h-3.5 text-[#F97316]" />
          </button>
        )}

        <div className="px-1.5 flex items-center gap-2 font-mono text-[11px] text-[#94A3B8]">
          <span
            aria-hidden="true"
            className={`w-2 h-2 rounded-full shrink-0 ${
              user ? 'bg-[#10B981]' : 'bg-[#52525B]'
            }`}
          />
          <span className="truncate">
            {user ? `Tenant ${user.tenantId}` : 'MCP Gateway Ready'}
          </span>
        </div>
      </div>
    </aside>
  );
}
