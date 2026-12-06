import { useCallback, useRef } from 'react';
import { ArrowRight } from 'lucide-react';
import { SectionGlassBorders } from './BrokenGlassFrame';
import { HeroCrystalWindow } from './HeroCrystalWindow';
import { IcyAmbientBackdrop } from './IcyAmbientBackdrop';
import { InterlockingCrystalSections } from './InterlockingCrystalSections';
import { TryItCrystalSandbox } from './TryItCrystalSandbox';

interface LandingPageProps {
  onLaunchConsole: (initialView?: 'timeline' | 'connect') => void;
  onOpenAuth: (mode: 'login' | 'signup') => void;
  userEmail: string | null;
}

export function LandingPage({ onLaunchConsole }: LandingPageProps) {
  const heroSectionRef = useRef<HTMLElement | null>(null);

  const handleWindowBrokenChange = useCallback((_broken: boolean) => {
    // Per-section borders render seamlessly inside the shattered hero and every lower section
  }, []);

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="relative min-h-screen w-full overflow-x-clip bg-[#04060A] text-[#F4F8FF]">
      {/* Fixed Cool Obsidian + Ambient Ice-Cyan/Silver Light & Fine Grid Backdrop */}
      <IcyAmbientBackdrop />

      {/* =====================================================================
          MINIMAL 3-ZONE STICKY TOP NAVBAR (Strict Top Bar Contract)
      ===================================================================== */}
      <header className="fixed top-0 left-0 right-0 z-40 h-16 bg-[#04060A]/45 backdrop-blur-md border-b border-[#67E8F9]/[0.14]">
        <div className="h-full max-w-[1160px] mx-auto px-8 sm:px-14 flex items-center justify-between gap-8">
          {/* Zone 1: Single-element Brand Wordmark */}
          <button
            type="button"
            onClick={() => scrollToSection('hero')}
            className="font-display text-[17px] font-bold tracking-[-0.03em] text-[#F4F8FF] hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            Rewind
          </button>

          {/* Zone 2: Clean single-line navigation links */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-8 text-[14px] font-medium text-[#CBD5E1]"
          >
            <button
              type="button"
              onClick={() => scrollToSection('features')}
              className="hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Features
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('how-it-works')}
              className="hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              How It Works
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('sandbox')}
              className="hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Try It
            </button>
            <button
              type="button"
              onClick={() => onLaunchConsole('connect')}
              className="hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Docs
            </button>
          </nav>

          {/* Zone 3: Single Primary Action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => onLaunchConsole('timeline')}
              className="icy-crystal-cta px-4 py-2 text-[13px] font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0"
            >
              Get Started
            </button>
          </div>
        </div>
      </header>

      {/* =====================================================================
          MAIN UNLOCKED SCROLL EXPERIENCE
      ===================================================================== */}
      <main className="relative">
        {/* 1. Full-Screen WebGL GLSL Icy Frosted Glass Hero -> 3D Shatter & Massive 90vw Rewind */}
        <HeroCrystalWindow
          heroSectionRef={heroSectionRef}
          onWindowBrokenChange={handleWindowBrokenChange}
          onTrySandbox={() => scrollToSection('sandbox')}
          onGetStarted={() => onLaunchConsole('timeline')}
        />

        {/* 2. Four Scroll-Driven Detaching Border Crystal Sections (CP #01 -> CP #04) */}
        <InterlockingCrystalSections />

        {/* 3. Compact Frosted Icy-Glass Interactive Try-It Strip (Framed by Seamless Section Borders) */}
        <div className="relative w-full">
          <SectionGlassBorders visible maskId="sandbox" />
          <TryItCrystalSandbox />
        </div>

        {/* 4. Clean Obsidian Closing CTA + Quiet Minimal Footer (Framed by Seamless Section Borders) */}
        <div className="relative w-full">
          <SectionGlassBorders visible maskId="deploy" />

          <section
            id="deploy"
            aria-label="Deploy Rewind"
            className="relative z-10 w-full max-w-[1120px] mx-auto px-10 sm:px-16 lg:px-20 pt-24 pb-28 sm:pt-32 sm:pb-36 border-t border-[#67E8F9]/[0.12]"
          >
            <div className="flex flex-col items-center text-center">
              <h2 className="font-display text-[38px] sm:text-[58px] font-extrabold tracking-[-0.035em] leading-[1.06] text-[#F4F8FF] max-w-[740px] [text-wrap:balance]">
                Let AI act. Never lose state.
              </h2>

              <p className="mt-5 text-[16px] sm:text-[18px] text-[#94A3B8] max-w-[520px] [text-wrap:balance]">
                Wrap any AI agent with automatic save points, safe practice runs, and instant undo.
              </p>

              <div className="mt-10 flex flex-wrap items-center justify-center gap-4">
                <button
                  type="button"
                  onClick={() => onLaunchConsole('timeline')}
                  className="icy-crystal-cta inline-flex items-center gap-2 px-7 py-3.5 text-[14px] font-semibold transition-all cursor-pointer whitespace-nowrap"
                >
                  <span>Deploy Rewind</span>
                  <ArrowRight className="w-4 h-4 text-[#A5F3FC]" />
                </button>

                <button
                  type="button"
                  onClick={() => onLaunchConsole('connect')}
                  className="px-6 py-3.5 border border-[#67E8F9]/30 hover:border-[#67E8F9]/65 bg-[#67E8F9]/[0.05] hover:bg-[#67E8F9]/[0.12] text-[#F4F8FF] text-[14px] font-medium transition-colors cursor-pointer whitespace-nowrap"
                >
                  Connect MCP Server
                </button>
              </div>
            </div>
          </section>

          <footer className="relative z-10 border-t border-[#67E8F9]/[0.12] bg-[#04060A]/80 backdrop-blur-sm">
            <div className="max-w-[1120px] mx-auto px-10 sm:px-16 lg:px-20 py-7 flex flex-col sm:flex-row items-center justify-between gap-4 text-[13px] text-[#64748B]">
              <span>© {new Date().getFullYear()} Rewind</span>
              <div className="flex items-center gap-6">
                <button
                  type="button"
                  onClick={() => scrollToSection('features')}
                  className="hover:text-[#CBD5E1] transition-colors cursor-pointer whitespace-nowrap"
                >
                  Features
                </button>
                <button
                  type="button"
                  onClick={() => scrollToSection('sandbox')}
                  className="hover:text-[#CBD5E1] transition-colors cursor-pointer whitespace-nowrap"
                >
                  Sandbox
                </button>
                <button
                  type="button"
                  onClick={() => onLaunchConsole('timeline')}
                  className="hover:text-[#CBD5E1] transition-colors cursor-pointer whitespace-nowrap"
                >
                  Console
                </button>
              </div>
            </div>
          </footer>
        </div>
      </main>
    </div>
  );
}
