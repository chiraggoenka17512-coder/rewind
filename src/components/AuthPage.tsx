import { useState, type FormEvent } from 'react';
import { ArrowLeft } from 'lucide-react';
import { IcyAmbientBackdrop } from './IcyAmbientBackdrop';

interface AuthPageProps {
  initialMode: 'login' | 'signup';
  onEmailLogin: (email: string, password: string) => Promise<void>;
  onEmailSignup: (name: string, email: string, password: string) => Promise<void>;
  onSwitchMode: (mode: 'login' | 'signup') => void;
  onGoHome: () => void;
}

export function AuthPage({
  initialMode,
  onEmailLogin,
  onEmailSignup,
  onSwitchMode,
  onGoHome,
}: AuthPageProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const isSignup = initialMode === 'signup';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (isSignup) {
        await onEmailSignup(name.trim() || 'Developer', email, password);
      } else {
        await onEmailLogin(email, password);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative min-h-screen w-full overflow-y-auto bg-[#04060A] text-[#F4F8FF] flex flex-col">
      <IcyAmbientBackdrop />

      <header className="relative z-10 h-16 px-6 sm:px-10 border-b border-[#C3E4F2]/[0.14] bg-[#04060A]/65 backdrop-blur-md flex items-center justify-between shrink-0">
        <button
          type="button"
          onClick={onGoHome}
          className="inline-flex items-center gap-2 text-sm font-medium text-[#CBD5E1] hover:text-white transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Rewind</span>
        </button>

        <span className="font-mono text-sm text-[#94A3B8]">http://localhost:3000/mcp</span>
      </header>

      <main className="relative z-10 flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-[#070B12]/85 backdrop-blur-xl border border-[#C3E4F2]/[0.18] p-6 space-y-5">
          <h1 className="font-display text-xl font-bold tracking-[-0.02em] text-[#F4F8FF]">
            {isSignup ? 'Create Account' : 'Sign In'}
          </h1>

          <form onSubmit={handleSubmit} className="space-y-4">
            {isSignup && (
              <div className="space-y-1.5">
                <label htmlFor="auth-name" className="block text-sm font-medium text-[#CBD5E1]">
                  Name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your name"
                  autoComplete="name"
                  className="w-full px-3.5 py-2.5 bg-[#04060A]/85 border border-[#C3E4F2]/[0.16] focus:border-[#67E8F9]/60 focus:outline-none text-sm text-[#F4F8FF] placeholder:text-[#64748B]"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="auth-email" className="block text-sm font-medium text-[#CBD5E1]">
                Email
              </label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@domain.com"
                autoComplete="email"
                className="w-full px-3.5 py-2.5 bg-[#04060A]/85 border border-[#C3E4F2]/[0.16] focus:border-[#67E8F9]/60 focus:outline-none text-sm text-[#F4F8FF] placeholder:text-[#64748B]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="auth-password" className="block text-sm font-medium text-[#CBD5E1]">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Min 6 characters"
                autoComplete={isSignup ? 'new-password' : 'current-password'}
                className="w-full px-3.5 py-2.5 bg-[#04060A]/85 border border-[#C3E4F2]/[0.16] focus:border-[#67E8F9]/60 focus:outline-none text-sm text-[#F4F8FF] placeholder:text-[#64748B]"
              />
            </div>

            {error && (
              <div className="px-3.5 py-2.5 border border-[#C3E4F2]/[0.2] bg-[#04060A] text-sm text-[#F4F8FF]">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="icy-crystal-cta w-full py-2.5 px-4 text-sm font-semibold transition-all cursor-pointer disabled:opacity-60"
            >
              {submitting ? 'Authenticating...' : isSignup ? 'Create Account' : 'Sign In'}
            </button>
          </form>

          <div className="pt-4 border-t border-[#C3E4F2]/[0.12] flex items-center justify-between text-sm text-[#94A3B8]">
            <span>{isSignup ? 'Already registered?' : 'Need an account?'}</span>
            <button
              type="button"
              onClick={() => {
                setError(null);
                onSwitchMode(isSignup ? 'login' : 'signup');
              }}
              className="text-[#F4F8FF] hover:text-[#A5E8F7] font-medium cursor-pointer"
            >
              {isSignup ? 'Sign In' : 'Sign Up'}
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
