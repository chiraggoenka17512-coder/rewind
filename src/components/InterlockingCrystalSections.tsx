import { useLayoutEffect, useRef, useState } from 'react';
import { motion, useScroll, useSpring, useTransform, type MotionValue } from 'framer-motion';
import { SectionGlassBorders } from './BrokenGlassFrame';

interface CrystalFeatureSpec {
  id: 'shield' | 'cube' | 'rewind' | 'lens';
  checkpoint: string;
  label: string;
  title: string;
  description: string;
  detail: string;
  flip: boolean;
}

interface BorderDockOffsets {
  leftX: number;
  rightX: number;
}

const CRYSTAL_FEATURES: CrystalFeatureSpec[] = [
  {
    id: 'shield',
    checkpoint: 'CP #01',
    label: 'Save Points',
    title: 'Auto-saves a backup before every single AI move.',
    description:
      'Every time an agent edits a file, queries a database, or calls an API, Rewind captures a clean snapshot first.',
    detail: 'Zero setup per action · 2ms overhead',
    flip: false,
  },
  {
    id: 'cube',
    checkpoint: 'CP #02',
    label: 'Practice Mode',
    title: 'Tests risky actions in a safe copy first — zero real harm.',
    description:
      'Destructive commands run inside an isolated shadow copy before anything touches your real data or customers.',
    detail: 'Isolated sandbox · 0% blast radius',
    flip: true,
  },
  {
    id: 'rewind',
    checkpoint: 'CP #03',
    label: 'Instant Undo',
    title: 'Rewinds mistakes back to normal in milliseconds with one click.',
    description:
      'If an agent drifts, breaks a check, or deletes the wrong record, snap straight back to the last clean save point.',
    detail: 'One-click rollback · <12ms restore',
    flip: false,
  },
  {
    id: 'lens',
    checkpoint: 'CP #04',
    label: 'Live Dashboard',
    title: 'Watch every AI action live and step in anytime.',
    description:
      'See every tool call, state change, and blocked mistake in one clear timeline—pause or undo at any moment.',
    detail: 'Real-time stream · Full diff history',
    flip: true,
  },
];

function getViewportBorderThickness(vw: number): number {
  if (vw >= 1280) return 86;
  if (vw >= 1024) return 72;
  if (vw >= 640) return 46;
  return 28;
}

/**
 * Unified luminous icy-cyan frosted glass SVG defs matching the hero frosted glass:
 * - Translucent icy-silver/cyan fill (rgba(195,228,242,0.22) -> rgba(225,242,250,0.34))
 * - Diagonal cool cyan-silver specular sheen bands matching the hero light palette
 * - Crisp thin silver-white specular rim gradients
 */
function CrystalSvgDefs({ prefix }: { prefix: string }) {
  return (
    <defs>
      <linearGradient id={`${prefix}-glass-a`} x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="rgba(228, 244, 252, 0.34)" />
        <stop offset="48%" stopColor="rgba(195, 228, 242, 0.22)" />
        <stop offset="100%" stopColor="rgba(220, 240, 250, 0.30)" />
      </linearGradient>
      <linearGradient id={`${prefix}-glass-b`} x1="100%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stopColor="rgba(225, 242, 250, 0.32)" />
        <stop offset="50%" stopColor="rgba(195, 228, 242, 0.20)" />
        <stop offset="100%" stopColor="rgba(228, 244, 252, 0.30)" />
      </linearGradient>
      {/* Subtle diagonal icy specular sheen matching hero window streaks */}
      <linearGradient id={`${prefix}-sheen`} x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="rgba(242, 251, 255, 0.24)" />
        <stop offset="26%" stopColor="rgba(195, 228, 242, 0.02)" />
        <stop offset="46%" stopColor="rgba(240, 250, 255, 0.26)" />
        <stop offset="60%" stopColor="rgba(195, 228, 242, 0.02)" />
        <stop offset="82%" stopColor="rgba(235, 248, 255, 0.16)" />
        <stop offset="100%" stopColor="rgba(195, 228, 242, 0.04)" />
      </linearGradient>
      <linearGradient id={`${prefix}-facet`} x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="rgba(240, 250, 255, 0.28)" />
        <stop offset="100%" stopColor="rgba(195, 228, 242, 0.04)" />
      </linearGradient>
      <linearGradient id={`${prefix}-rim`} x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="rgba(245, 252, 255, 0.92)" />
        <stop offset="50%" stopColor="rgba(205, 234, 248, 0.78)" />
        <stop offset="100%" stopColor="rgba(242, 250, 255, 0.90)" />
      </linearGradient>
      <radialGradient id={`${prefix}-core-glow`} cx="50%" cy="50%" r="50%">
        <stop offset="0%" stopColor="rgba(205, 236, 250, 0.32)" />
        <stop offset="52%" stopColor="rgba(180, 224, 244, 0.14)" />
        <stop offset="100%" stopColor="rgba(195, 228, 242, 0)" />
      </radialGradient>
    </defs>
  );
}

/** Crisp thin silver-white specular edge with delicate dark inner bevel (no thick muddy outlines) */
function CrystalBevelOutline({ d, rimGradId }: { d: string; rimGradId: string }) {
  return (
    <>
      <path
        d={d}
        fill="none"
        stroke="rgba(4, 10, 18, 0.42)"
        strokeWidth="1.15"
        strokeLinejoin="round"
        transform="translate(0.9, 0.9)"
      />
      <path
        d={d}
        fill="none"
        stroke="rgba(195, 232, 248, 0.28)"
        strokeWidth="2.3"
        strokeLinejoin="round"
      />
      <path d={d} fill="none" stroke={`url(#${rimGradId})`} strokeWidth="1.2" strokeLinejoin="round" />
    </>
  );
}

/**
 * 1. CP #01 — Fractured Icy Crystal Shield
 */
function CrystalShieldObject({
  progress,
  dock,
}: {
  progress: MotionValue<number>;
  dock: BorderDockOffsets;
}) {
  const leftX = useTransform(progress, [0, 0.15, 0.5, 1], [dock.leftX, dock.leftX, 0, 0], {
    clamp: true,
  });
  const leftY = useTransform(progress, [0, 0.15, 0.5, 1], [-14, -14, 0, 0], { clamp: true });
  const leftRot = useTransform(progress, [0, 0.15, 0.5, 1], [-8, -8, 0, 0], { clamp: true });

  const rightX = useTransform(progress, [0, 0.15, 0.5, 1], [dock.rightX, dock.rightX, 0, 0], {
    clamp: true,
  });
  const rightY = useTransform(progress, [0, 0.15, 0.5, 1], [14, 14, 0, 0], { clamp: true });
  const rightRot = useTransform(progress, [0, 0.15, 0.5, 1], [8, 8, 0, 0], { clamp: true });

  const seamFlash = useTransform(progress, [0, 0.46, 0.51, 0.62, 1], [0, 0, 0.95, 0.34, 0.34], {
    clamp: true,
  });
  const coreOpacity = useTransform(progress, [0, 0.34, 0.5, 1], [0, 0, 1, 1], { clamp: true });

  const seamPath = 'M 190 34 L 172 98 L 208 152 L 172 208 L 206 258 L 190 314';
  const leftHalfPath =
    'M 190 34 L 66 78 L 72 178 C 78 238 128 282 190 314 L 206 258 L 172 208 L 208 152 L 172 98 Z';
  const rightHalfPath =
    'M 190 34 L 314 78 L 308 178 C 302 238 252 282 190 314 L 206 258 L 172 208 L 208 152 L 172 98 Z';

  return (
    <svg viewBox="0 0 380 340" className="w-full max-w-[380px] h-auto overflow-visible">
      <CrystalSvgDefs prefix="shield" />
      <motion.circle
        cx="190"
        cy="174"
        r="142"
        fill="url(#shield-core-glow)"
        style={{ opacity: coreOpacity }}
      />

      <motion.g style={{ x: leftX, y: leftY, rotate: leftRot, transformOrigin: '132px 174px' }}>
        <path d={leftHalfPath} fill="url(#shield-glass-a)" />
        <path d={leftHalfPath} fill="url(#shield-sheen)" />
        <polygon points="190,34 66,78 172,152 172,98" fill="url(#shield-facet)" />
        <polygon points="148,176 172,152 172,208 146,192" fill="rgba(225, 242, 250, 0.24)" />
        <CrystalBevelOutline d={leftHalfPath} rimGradId="shield-rim" />
      </motion.g>

      <motion.g style={{ x: rightX, y: rightY, rotate: rightRot, transformOrigin: '248px 174px' }}>
        <path d={rightHalfPath} fill="url(#shield-glass-b)" />
        <path d={rightHalfPath} fill="url(#shield-sheen)" />
        <polygon points="314,78 308,178 208,152 248,108" fill="url(#shield-facet)" />
        <polygon points="208,152 232,188 206,258 172,208" fill="rgba(225, 242, 250, 0.22)" />
        <CrystalBevelOutline d={rightHalfPath} rimGradId="shield-rim" />
      </motion.g>

      <motion.g style={{ opacity: seamFlash }}>
        <path
          d={seamPath}
          fill="none"
          stroke="rgba(195, 232, 248, 0.45)"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={seamPath}
          fill="none"
          stroke="rgba(242, 250, 255, 0.94)"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </motion.g>
    </svg>
  );
}

/**
 * 2. CP #02 — Fractured Isometric Crystal Cube
 */
function CrystalCubeObject({
  progress,
  dock,
}: {
  progress: MotionValue<number>;
  dock: BorderDockOffsets;
}) {
  const leftX = useTransform(progress, [0, 0.15, 0.5, 1], [dock.leftX, dock.leftX, 0, 0], {
    clamp: true,
  });
  const leftY = useTransform(progress, [0, 0.15, 0.5, 1], [14, 14, 0, 0], { clamp: true });
  const leftRot = useTransform(progress, [0, 0.15, 0.5, 1], [-8, -8, 0, 0], { clamp: true });

  const rightX = useTransform(progress, [0, 0.15, 0.5, 1], [dock.rightX, dock.rightX, 0, 0], {
    clamp: true,
  });
  const rightY = useTransform(progress, [0, 0.15, 0.5, 1], [-14, -14, 0, 0], { clamp: true });
  const rightRot = useTransform(progress, [0, 0.15, 0.5, 1], [8, 8, 0, 0], { clamp: true });

  const seamFlash = useTransform(progress, [0, 0.46, 0.51, 0.62, 1], [0, 0, 0.95, 0.34, 0.34], {
    clamp: true,
  });
  const coreGlow = useTransform(progress, [0, 0.34, 0.5, 1], [0, 0, 1, 1], { clamp: true });

  const seamPath = 'M 190 42 L 174 96 L 208 148 L 170 206 L 204 252 L 190 304';
  const leftHalfPath =
    'M 190 42 L 74 106 L 74 238 L 190 304 L 204 252 L 170 206 L 208 148 L 174 96 Z';
  const rightHalfPath =
    'M 190 42 L 306 106 L 306 238 L 190 304 L 204 252 L 170 206 L 208 148 L 174 96 Z';

  return (
    <svg viewBox="0 0 380 340" className="w-full max-w-[380px] h-auto overflow-visible">
      <CrystalSvgDefs prefix="cube" />
      <motion.circle
        cx="190"
        cy="174"
        r="138"
        fill="url(#cube-core-glow)"
        style={{ opacity: coreGlow }}
      />

      <motion.g style={{ x: leftX, y: leftY, rotate: leftRot, transformOrigin: '132px 174px' }}>
        <path d={leftHalfPath} fill="url(#cube-glass-a)" />
        <path d={leftHalfPath} fill="url(#cube-sheen)" />
        <polygon points="190,42 74,106 190,172 208,148 174,96" fill="url(#cube-facet)" />
        <line
          x1="74"
          y1="106"
          x2="188"
          y2="170"
          stroke="rgba(238, 249, 255, 0.45)"
          strokeWidth="1"
        />
        <polygon
          points="190,148 166,174 190,200"
          fill="rgba(225, 242, 250, 0.34)"
          stroke="rgba(240, 250, 255, 0.85)"
          strokeWidth="0.95"
        />
        <CrystalBevelOutline d={leftHalfPath} rimGradId="cube-rim" />
      </motion.g>

      <motion.g style={{ x: rightX, y: rightY, rotate: rightRot, transformOrigin: '248px 174px' }}>
        <path d={rightHalfPath} fill="url(#cube-glass-b)" />
        <path d={rightHalfPath} fill="url(#cube-sheen)" />
        <polygon points="306,106 306,238 190,304 204,252 170,206" fill="url(#cube-facet)" />
        <line
          x1="306"
          y1="106"
          x2="192"
          y2="170"
          stroke="rgba(238, 249, 255, 0.45)"
          strokeWidth="1"
        />
        <polygon
          points="190,148 214,174 190,200"
          fill="rgba(215, 238, 248, 0.28)"
          stroke="rgba(240, 250, 255, 0.85)"
          strokeWidth="0.95"
        />
        <CrystalBevelOutline d={rightHalfPath} rimGradId="cube-rim" />
      </motion.g>

      <motion.g style={{ opacity: seamFlash }}>
        <path
          d={seamPath}
          fill="none"
          stroke="rgba(195, 232, 248, 0.45)"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={seamPath}
          fill="none"
          stroke="rgba(242, 250, 255, 0.94)"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </motion.g>
    </svg>
  );
}

/**
 * 3. CP #03 — Fractured Crystal Rewind Clock
 */
function CrystalRewindObject({
  progress,
  dock,
}: {
  progress: MotionValue<number>;
  dock: BorderDockOffsets;
}) {
  const leftArcX = useTransform(progress, [0, 0.15, 0.5, 1], [dock.leftX, dock.leftX, 0, 0], {
    clamp: true,
  });
  const leftArcY = useTransform(progress, [0, 0.15, 0.5, 1], [-16, -16, 0, 0], { clamp: true });
  const leftArcRot = useTransform(progress, [0, 0.15, 0.5, 1], [-9, -9, 0, 0], { clamp: true });

  const rightArcX = useTransform(progress, [0, 0.15, 0.5, 1], [dock.rightX, dock.rightX, 0, 0], {
    clamp: true,
  });
  const rightArcY = useTransform(progress, [0, 0.15, 0.5, 1], [16, 16, 0, 0], { clamp: true });
  const rightArcRot = useTransform(progress, [0, 0.15, 0.5, 1], [9, 9, 0, 0], { clamp: true });

  const handRotate = useTransform(progress, [0.15, 0.5, 1], [72, 0, 0], { clamp: true });
  const seamFlash = useTransform(progress, [0, 0.46, 0.51, 0.62, 1], [0, 0, 0.95, 0.34, 0.34], {
    clamp: true,
  });
  const coreGlow = useTransform(progress, [0, 0.34, 0.5, 1], [0, 0, 1, 1], { clamp: true });

  const upperArc =
    'M 64 166 L 106 112 L 102 144 C 122 86 178 58 242 74 L 232 100 L 250 112 L 228 118 C 184 104 146 122 134 156 L 160 162 L 96 202 Z';
  const lowerArc =
    'M 242 74 L 232 100 L 250 112 L 228 118 C 258 134 270 176 250 212 C 228 248 180 258 144 238 L 134 256 L 116 244 L 122 272 C 178 302 252 284 286 228 C 318 172 300 102 242 74 Z';

  const seamTop = 'M 242 74 L 232 100 L 250 112 L 228 118';
  const seamBot = 'M 144 238 L 134 256 L 116 244 L 122 272';

  return (
    <svg viewBox="0 0 380 340" className="w-full max-w-[380px] h-auto overflow-visible">
      <CrystalSvgDefs prefix="rewind" />
      <motion.circle
        cx="190"
        cy="174"
        r="138"
        fill="url(#rewind-core-glow)"
        style={{ opacity: coreGlow }}
      />

      <motion.g
        style={{ x: leftArcX, y: leftArcY, rotate: leftArcRot, transformOrigin: '148px 132px' }}
      >
        <path d={upperArc} fill="url(#rewind-glass-a)" />
        <path d={upperArc} fill="url(#rewind-sheen)" />
        <CrystalBevelOutline d={upperArc} rimGradId="rewind-rim" />
      </motion.g>

      <motion.g
        style={{ x: rightArcX, y: rightArcY, rotate: rightArcRot, transformOrigin: '220px 184px' }}
      >
        <path d={lowerArc} fill="url(#rewind-glass-b)" />
        <path d={lowerArc} fill="url(#rewind-sheen)" />
        <CrystalBevelOutline d={lowerArc} rimGradId="rewind-rim" />
        <motion.g style={{ rotate: handRotate, transformOrigin: '190px 174px' }}>
          <polygon
            points="190,130 195,174 190,184 185,174"
            fill="rgba(235, 248, 255, 0.92)"
            stroke="rgba(195, 232, 248, 0.8)"
            strokeWidth="0.9"
          />
          <line
            x1="190"
            y1="174"
            x2="226"
            y2="192"
            stroke="rgba(225, 244, 252, 0.9)"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <circle
            cx="190"
            cy="174"
            r="5.5"
            fill="rgba(238, 249, 255, 0.95)"
            stroke="rgba(255, 255, 255, 0.95)"
            strokeWidth="1.2"
          />
        </motion.g>
      </motion.g>

      <motion.g style={{ opacity: seamFlash }}>
        <path
          d={seamTop}
          fill="none"
          stroke="rgba(195, 232, 248, 0.45)"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={seamTop}
          fill="none"
          stroke="rgba(242, 250, 255, 0.94)"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={seamBot}
          fill="none"
          stroke="rgba(195, 232, 248, 0.45)"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={seamBot}
          fill="none"
          stroke="rgba(242, 250, 255, 0.94)"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </motion.g>
    </svg>
  );
}

/**
 * 4. CP #04 — Fractured Crystal Eye Lens
 */
function CrystalLensObject({
  progress,
  dock,
}: {
  progress: MotionValue<number>;
  dock: BorderDockOffsets;
}) {
  const leftX = useTransform(progress, [0, 0.15, 0.5, 1], [dock.leftX, dock.leftX, 0, 0], {
    clamp: true,
  });
  const leftY = useTransform(progress, [0, 0.15, 0.5, 1], [-14, -14, 0, 0], { clamp: true });
  const leftRot = useTransform(progress, [0, 0.15, 0.5, 1], [-8, -8, 0, 0], { clamp: true });

  const rightX = useTransform(progress, [0, 0.15, 0.5, 1], [dock.rightX, dock.rightX, 0, 0], {
    clamp: true,
  });
  const rightY = useTransform(progress, [0, 0.15, 0.5, 1], [14, 14, 0, 0], { clamp: true });
  const rightRot = useTransform(progress, [0, 0.15, 0.5, 1], [8, 8, 0, 0], { clamp: true });

  const seamFlash = useTransform(progress, [0, 0.46, 0.51, 0.62, 1], [0, 0, 0.95, 0.34, 0.34], {
    clamp: true,
  });
  const coreGlow = useTransform(progress, [0, 0.34, 0.5, 1], [0, 0, 1, 1], { clamp: true });

  const seamPath = 'M 190 66 L 172 118 L 208 164 L 172 222 L 190 282';
  const leftFrame =
    'M 190 66 C 138 66 82 96 42 174 C 82 252 138 282 190 282 L 172 222 L 208 164 L 172 118 Z';
  const rightFrame =
    'M 190 66 C 242 66 298 96 338 174 C 298 252 242 282 190 282 L 172 222 L 208 164 L 172 118 Z';

  return (
    <svg viewBox="0 0 380 340" className="w-full max-w-[380px] h-auto overflow-visible">
      <CrystalSvgDefs prefix="lens" />
      <motion.circle
        cx="190"
        cy="174"
        r="140"
        fill="url(#lens-core-glow)"
        style={{ opacity: coreGlow }}
      />

      <motion.g style={{ x: leftX, y: leftY, rotate: leftRot, transformOrigin: '116px 174px' }}>
        <path d={leftFrame} fill="url(#lens-glass-a)" />
        <path d={leftFrame} fill="url(#lens-sheen)" />
        <polygon points="42,174 172,118 172,222" fill="url(#lens-facet)" />
        <path
          d="M 190 122 A 52 52 0 0 0 190 226 L 172 222 L 208 164 L 172 118 Z"
          fill="rgba(195, 228, 242, 0.16)"
          stroke="rgba(235, 248, 255, 0.72)"
          strokeWidth="1.05"
        />
        <polygon
          points="190,156 172,174 190,192"
          fill="rgba(235, 248, 255, 0.85)"
          stroke="rgba(255, 255, 255, 0.92)"
          strokeWidth="0.95"
        />
        <CrystalBevelOutline d={leftFrame} rimGradId="lens-rim" />
      </motion.g>

      <motion.g style={{ x: rightX, y: rightY, rotate: rightRot, transformOrigin: '264px 174px' }}>
        <path d={rightFrame} fill="url(#lens-glass-b)" />
        <path d={rightFrame} fill="url(#lens-sheen)" />
        <polygon points="338,174 208,164 190,282" fill="url(#lens-facet)" />
        <path
          d="M 190 122 A 52 52 0 0 1 190 226 L 172 222 L 208 164 L 172 118 Z"
          fill="rgba(195, 228, 242, 0.14)"
          stroke="rgba(235, 248, 255, 0.72)"
          strokeWidth="1.05"
        />
        <polygon
          points="190,156 208,174 190,192"
          fill="rgba(218, 242, 252, 0.8)"
          stroke="rgba(255, 255, 255, 0.92)"
          strokeWidth="0.95"
        />
        <CrystalBevelOutline d={rightFrame} rimGradId="lens-rim" />
      </motion.g>

      <motion.g style={{ opacity: seamFlash }}>
        <path
          d={seamPath}
          fill="none"
          stroke="rgba(195, 232, 248, 0.45)"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={seamPath}
          fill="none"
          stroke="rgba(242, 250, 255, 0.94)"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </motion.g>
    </svg>
  );
}

function InterlockingFeatureRow({ spec }: { spec: CrystalFeatureSpec }) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const objectBoxRef = useRef<HTMLDivElement | null>(null);
  const [dockOffsets, setDockOffsets] = useState<BorderDockOffsets>({ leftX: -620, rightX: 620 });

  const { scrollYProgress } = useScroll({
    target: rowRef,
    offset: ['start end', 'end start'],
  });

  const smoothProgress = useSpring(scrollYProgress, {
    stiffness: 250,
    damping: 30,
    mass: 0.3,
  });

  useLayoutEffect(() => {
    const computeDock = () => {
      const box = objectBoxRef.current;
      if (!box) return;
      const rect = box.getBoundingClientRect();
      if (rect.width <= 10) return;

      const vw = window.innerWidth;
      const borderW = getViewportBorderThickness(vw);
      const scale = 380 / rect.width;

      const leftSocketCenter = (borderW * 0.58 - rect.left) * scale;
      const rightSocketCenter = (vw - borderW * 0.58 - rect.left) * scale;

      setDockOffsets({
        leftX: Math.round(leftSocketCenter - 122),
        rightX: Math.round(rightSocketCenter - 258),
      });
    };

    computeDock();
    window.addEventListener('resize', computeDock, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && objectBoxRef.current) {
      ro = new ResizeObserver(computeDock);
      ro.observe(objectBoxRef.current);
    }
    return () => {
      window.removeEventListener('resize', computeDock);
      if (ro) ro.disconnect();
    };
  }, [spec.flip]);

  const renderObject = () => {
    if (spec.id === 'shield') return <CrystalShieldObject progress={smoothProgress} dock={dockOffsets} />;
    if (spec.id === 'cube') return <CrystalCubeObject progress={smoothProgress} dock={dockOffsets} />;
    if (spec.id === 'rewind') return <CrystalRewindObject progress={smoothProgress} dock={dockOffsets} />;
    return <CrystalLensObject progress={smoothProgress} dock={dockOffsets} />;
  };

  return (
    <div
      ref={rowRef}
      id={spec.id === 'shield' ? 'features' : spec.id === 'rewind' ? 'how-it-works' : undefined}
      className="relative w-full py-20 sm:py-28 scroll-mt-20"
    >
      {/* Per-Section Seamless Luminous Icy Glass Borders with Cutout Sockets */}
      <SectionGlassBorders
        visible
        maskId={spec.id}
        withSockets
        progress={smoothProgress}
      />

      <div className="relative z-20 w-full max-w-[1120px] mx-auto px-10 sm:px-16 lg:px-20 pt-2 border-t border-[#C3E4F2]/[0.14]">
        <div className="grid grid-cols-1 lg:grid-cols-12 items-center gap-12 lg:gap-16 pt-10 sm:pt-12">
          {/* Copy Column */}
          <div className={`lg:col-span-6 ${spec.flip ? 'lg:order-2' : 'lg:order-1'}`}>
            <div className="flex items-center gap-2.5 font-mono text-[12px] tracking-[0.14em] text-[#A5E8F7] mb-4 tabular-nums">
              <span>{spec.checkpoint}</span>
              <span aria-hidden="true" className="text-white/25">
                ·
              </span>
              <span className="text-[#CBD5E1]">{spec.label}</span>
            </div>

            <h2 className="font-display text-[30px] sm:text-[40px] font-bold tracking-[-0.03em] leading-[1.12] text-[#F4F8FF] [text-wrap:balance]">
              {spec.title}
            </h2>

            <p className="mt-5 text-[16px] leading-[1.68] text-[#94A3B8] max-w-[500px]">
              {spec.description}
            </p>

            <p className="mt-6 font-mono text-[12px] tracking-[0.04em] text-[#C8ECF8]/85 tabular-nums">
              {spec.detail}
            </p>
          </div>

          {/* Interlocking Crystal Object Column */}
          <div
            className={`lg:col-span-6 flex items-center justify-center ${
              spec.flip ? 'lg:order-1' : 'lg:order-2'
            }`}
          >
            <div
              ref={objectBoxRef}
              className="relative w-full max-w-[420px] aspect-[380/340] flex items-center justify-center overflow-visible"
            >
              {renderObject()}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function InterlockingCrystalSections() {
  return (
    <section
      aria-label="Core Rewind safeguards"
      className="relative z-10 w-full overflow-x-clip"
    >
      {CRYSTAL_FEATURES.map((spec) => (
        <InterlockingFeatureRow key={spec.id} spec={spec} />
      ))}
    </section>
  );
}
