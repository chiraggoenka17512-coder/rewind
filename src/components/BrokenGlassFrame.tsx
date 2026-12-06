import { motion, useTransform, type MotionValue } from 'framer-motion';

interface SectionGlassBordersProps {
  visible?: boolean;
  /** Unique ID per section when SVG cutout sockets are enabled */
  maskId?: string;
  /** Enable real cutout sockets where CP #01-#04 crystal chunks detach */
  withSockets?: boolean;
  /** Scroll progress (0..1) driving the socket breakaway fracture spark at 0.15..0.28 */
  progress?: MotionValue<number>;
}

/**
 * Seamless tileable jagged polygon coordinates:
 * Left border starts & ends at x=76 (y=0 and y=1000) so adjacent sections join seamlessly.
 * Right border starts & ends at x=24 (y=0 and y=1000) for identical seamless vertical tiling.
 */
const LEFT_POLY_POINTS =
  '0,0 76,0 92,75 64,155 88,245 72,320 94,410 66,500 92,590 72,680 90,770 62,855 86,930 76,1000 0,1000';
const LEFT_EDGE_LINE =
  '76,0 92,75 64,155 88,245 72,320 94,410 66,500 92,590 72,680 90,770 62,855 86,930 76,1000';

const RIGHT_POLY_POINTS =
  '100,0 24,0 8,75 36,155 12,245 28,320 6,410 34,500 8,590 28,680 10,770 38,855 14,930 24,1000 100,1000';
const RIGHT_EDGE_LINE =
  '24,0 8,75 36,155 12,245 28,320 6,410 34,500 8,590 28,680 10,770 38,855 14,930 24,1000';

// Real recessed cutout socket polygons masked OUT of the left & right borders (y=320..680)
const LEFT_SOCKET_POLY = '100,320 72,320 38,382 62,462 30,536 58,614 72,680 100,680';
const LEFT_SOCKET_RIM = '72,320 38,382 62,462 30,536 58,614 72,680';

const RIGHT_SOCKET_POLY = '0,320 28,320 62,382 38,462 70,536 42,614 28,680 0,680';
const RIGHT_SOCKET_RIM = '28,320 62,382 38,462 70,536 42,614 28,680';

// Matching CSS clip-path polygons for true backdrop-filter: blur(16px) luminous icy frosted glass
const LEFT_CLIP_SOLID =
  'polygon(0% 0%, 76% 0%, 92% 7.5%, 64% 15.5%, 88% 24.5%, 72% 32%, 94% 41%, 66% 50%, 92% 59%, 72% 68%, 90% 77%, 62% 85.5%, 86% 93%, 76% 100%, 0% 100%)';
const LEFT_CLIP_SOCKET =
  'polygon(0% 0%, 76% 0%, 92% 7.5%, 64% 15.5%, 88% 24.5%, 72% 32%, 38% 38.2%, 62% 46.2%, 30% 53.6%, 58% 61.4%, 72% 68%, 90% 77%, 62% 85.5%, 86% 93%, 76% 100%, 0% 100%)';

const RIGHT_CLIP_SOLID =
  'polygon(100% 0%, 24% 0%, 8% 7.5%, 36% 15.5%, 12% 24.5%, 28% 32%, 6% 41%, 34% 50%, 8% 59%, 28% 68%, 10% 77%, 38% 85.5%, 14% 93%, 24% 100%, 100% 100%)';
const RIGHT_CLIP_SOCKET =
  'polygon(100% 0%, 24% 0%, 8% 7.5%, 36% 15.5%, 12% 24.5%, 28% 32%, 62% 38.2%, 38% 46.2%, 70% 53.6%, 42% 61.4%, 28% 68%, 10% 77%, 38% 85.5%, 14% 93%, 24% 100%, 100% 100%)';

function SocketBreakawaySpark({
  side,
  progress,
}: {
  side: 'left' | 'right';
  progress: MotionValue<number>;
}) {
  // Subtle crisp silver-white fracture highlight right at breakaway (0.15 -> 0.28)
  const sparkOpacity = useTransform(progress, [0, 0.13, 0.19, 0.3, 1], [0, 0, 0.9, 0.22, 0.22], {
    clamp: true,
  });
  const rimPoints = side === 'left' ? LEFT_SOCKET_RIM : RIGHT_SOCKET_RIM;

  return (
    <motion.g style={{ opacity: sparkOpacity }}>
      <polyline
        points={rimPoints}
        fill="none"
        stroke="rgba(195, 232, 248, 0.45)"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <polyline
        points={rimPoints}
        fill="none"
        stroke="rgba(240, 250, 255, 0.95)"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </motion.g>
  );
}

/**
 * Per-section seamless luminous icy-cyan frosted glass jagged left & right borders.
 * Uses true CSS clip-path + backdrop-filter: blur(16px) with luminous icy-silver/cyan
 * glass tint (rgba(195,228,242,0.18) -> rgba(225,242,250,0.28)), subtle diagonal
 * specular sheen, and crisp thin silver-white specular edges matching the hero glass.
 */
export function SectionGlassBorders({
  visible = true,
  maskId = 'default',
  withSockets = false,
  progress,
}: SectionGlassBordersProps) {
  const leftMaskId = `icy-border-left-mask-${maskId}`;
  const rightMaskId = `icy-border-right-mask-${maskId}`;
  const leftSheenId = `icy-border-left-sheen-${maskId}`;
  const rightSheenId = `icy-border-right-sheen-${maskId}`;

  const leftClip = withSockets ? LEFT_CLIP_SOCKET : LEFT_CLIP_SOLID;
  const rightClip = withSockets ? RIGHT_CLIP_SOCKET : RIGHT_CLIP_SOLID;

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 z-10 transition-opacity duration-500 ${
        visible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      {/* LEFT JAGGED LUMINOUS ICY-CYAN FROSTED GLASS BORDER */}
      <div className="absolute left-0 top-0 bottom-0 w-[28px] sm:w-[46px] lg:w-[72px] xl:w-[86px]">
        {/* Real frosted backdrop-filter: blur(16px) luminous icy glass body */}
        <div
          className="absolute inset-0"
          style={{
            clipPath: leftClip,
            WebkitClipPath: leftClip,
            background:
              'linear-gradient(128deg, rgba(225, 242, 250, 0.28) 0%, rgba(195, 228, 242, 0.18) 46%, rgba(225, 242, 250, 0.26) 100%)',
            backdropFilter: 'blur(16px) saturate(140%)',
            WebkitBackdropFilter: 'blur(16px) saturate(140%)',
          }}
        >
          {/* Subtle diagonal icy specular sheen matching hero light bands */}
          <div
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(132deg, rgba(240, 250, 255, 0.20) 0%, rgba(195, 228, 242, 0.02) 28%, rgba(235, 248, 255, 0.22) 48%, rgba(195, 228, 242, 0.02) 66%, rgba(235, 248, 255, 0.16) 88%, rgba(215, 238, 248, 0.04) 100%)',
            }}
          />
        </div>

        {/* Crisp thin silver-white specular edges & delicate internal crystal lines */}
        <svg
          viewBox="0 0 100 1000"
          preserveAspectRatio="none"
          className="relative w-full h-full block overflow-visible"
        >
          <defs>
            <linearGradient id={leftSheenId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="rgba(235, 248, 255, 0.16)" />
              <stop offset="45%" stopColor="rgba(195, 228, 242, 0.02)" />
              <stop offset="100%" stopColor="rgba(225, 242, 250, 0.14)" />
            </linearGradient>
            {withSockets && (
              <mask id={leftMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="1000">
                <rect x="0" y="0" width="100" height="1000" fill="white" />
                <polygon points={LEFT_SOCKET_POLY} fill="black" />
              </mask>
            )}
          </defs>

          <g mask={withSockets ? `url(#${leftMaskId})` : undefined}>
            <polygon points={LEFT_POLY_POINTS} fill={`url(#${leftSheenId})`} />

            {/* Subtle internal hairline facets */}
            <g stroke="rgba(235, 248, 255, 0.24)" strokeWidth="0.85" fill="none">
              <polyline points="0,60 44,72 92,75" vectorEffect="non-scaling-stroke" />
              <polyline points="0,210 38,236 88,245" vectorEffect="non-scaling-stroke" />
              <polyline points="0,475 40,488 66,500" vectorEffect="non-scaling-stroke" />
              <polyline points="0,740 44,760 90,770" vectorEffect="non-scaling-stroke" />
              <polyline points="0,910 42,922 86,930" vectorEffect="non-scaling-stroke" />
            </g>

            {/* Crisp thin silver-white specular edge + subtle refractive inner shadow */}
            <polyline
              points={LEFT_EDGE_LINE}
              fill="none"
              stroke="rgba(4, 10, 18, 0.45)"
              strokeWidth="1.2"
              strokeLinejoin="round"
              transform="translate(-1.1, 0)"
              vectorEffect="non-scaling-stroke"
            />
            <polyline
              points={LEFT_EDGE_LINE}
              fill="none"
              stroke="rgba(195, 232, 248, 0.32)"
              strokeWidth="2.4"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
            <polyline
              points={LEFT_EDGE_LINE}
              fill="none"
              stroke="rgba(238, 249, 255, 0.88)"
              strokeWidth="1.25"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </g>

          {/* Exposed crisp thin specular rim along the recessed cutout socket */}
          {withSockets && (
            <g>
              <polyline
                points={LEFT_SOCKET_RIM}
                fill="none"
                stroke="rgba(4, 10, 18, 0.45)"
                strokeWidth="1.2"
                strokeLinejoin="round"
                transform="translate(-1.0, 0)"
                vectorEffect="non-scaling-stroke"
              />
              <polyline
                points={LEFT_SOCKET_RIM}
                fill="none"
                stroke="rgba(195, 232, 248, 0.34)"
                strokeWidth="2.2"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
              <polyline
                points={LEFT_SOCKET_RIM}
                fill="none"
                stroke="rgba(238, 249, 255, 0.88)"
                strokeWidth="1.2"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
              {progress && <SocketBreakawaySpark side="left" progress={progress} />}
            </g>
          )}
        </svg>
      </div>

      {/* RIGHT JAGGED LUMINOUS ICY-CYAN FROSTED GLASS BORDER */}
      <div className="absolute right-0 top-0 bottom-0 w-[28px] sm:w-[46px] lg:w-[72px] xl:w-[86px]">
        {/* Real frosted backdrop-filter: blur(16px) luminous icy glass body */}
        <div
          className="absolute inset-0"
          style={{
            clipPath: rightClip,
            WebkitClipPath: rightClip,
            background:
              'linear-gradient(232deg, rgba(225, 242, 250, 0.28) 0%, rgba(195, 228, 242, 0.18) 46%, rgba(225, 242, 250, 0.26) 100%)',
            backdropFilter: 'blur(16px) saturate(140%)',
            WebkitBackdropFilter: 'blur(16px) saturate(140%)',
          }}
        >
          {/* Subtle diagonal icy specular sheen matching hero light bands */}
          <div
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(132deg, rgba(240, 250, 255, 0.18) 0%, rgba(195, 228, 242, 0.02) 30%, rgba(235, 248, 255, 0.22) 52%, rgba(195, 228, 242, 0.02) 70%, rgba(235, 248, 255, 0.16) 90%, rgba(215, 238, 248, 0.04) 100%)',
            }}
          />
        </div>

        {/* Crisp thin silver-white specular edges & delicate internal crystal lines */}
        <svg
          viewBox="0 0 100 1000"
          preserveAspectRatio="none"
          className="relative w-full h-full block overflow-visible"
        >
          <defs>
            <linearGradient id={rightSheenId} x1="100%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="rgba(235, 248, 255, 0.16)" />
              <stop offset="45%" stopColor="rgba(195, 228, 242, 0.02)" />
              <stop offset="100%" stopColor="rgba(225, 242, 250, 0.14)" />
            </linearGradient>
            {withSockets && (
              <mask id={rightMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="1000">
                <rect x="0" y="0" width="100" height="1000" fill="white" />
                <polygon points={RIGHT_SOCKET_POLY} fill="black" />
              </mask>
            )}
          </defs>

          <g mask={withSockets ? `url(#${rightMaskId})` : undefined}>
            <polygon points={RIGHT_POLY_POINTS} fill={`url(#${rightSheenId})`} />

            <g stroke="rgba(235, 248, 255, 0.24)" strokeWidth="0.85" fill="none">
              <polyline points="100,60 56,72 8,75" vectorEffect="non-scaling-stroke" />
              <polyline points="100,210 62,236 12,245" vectorEffect="non-scaling-stroke" />
              <polyline points="100,475 60,488 34,500" vectorEffect="non-scaling-stroke" />
              <polyline points="100,740 56,760 10,770" vectorEffect="non-scaling-stroke" />
              <polyline points="100,910 58,922 14,930" vectorEffect="non-scaling-stroke" />
            </g>

            {/* Crisp thin silver-white specular edge + subtle refractive inner shadow */}
            <polyline
              points={RIGHT_EDGE_LINE}
              fill="none"
              stroke="rgba(4, 10, 18, 0.45)"
              strokeWidth="1.2"
              strokeLinejoin="round"
              transform="translate(1.1, 0)"
              vectorEffect="non-scaling-stroke"
            />
            <polyline
              points={RIGHT_EDGE_LINE}
              fill="none"
              stroke="rgba(195, 232, 248, 0.32)"
              strokeWidth="2.4"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
            <polyline
              points={RIGHT_EDGE_LINE}
              fill="none"
              stroke="rgba(238, 249, 255, 0.88)"
              strokeWidth="1.25"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </g>

          {/* Exposed crisp thin specular rim along the recessed cutout socket */}
          {withSockets && (
            <g>
              <polyline
                points={RIGHT_SOCKET_RIM}
                fill="none"
                stroke="rgba(4, 10, 18, 0.45)"
                strokeWidth="1.2"
                strokeLinejoin="round"
                transform="translate(1.0, 0)"
                vectorEffect="non-scaling-stroke"
              />
              <polyline
                points={RIGHT_SOCKET_RIM}
                fill="none"
                stroke="rgba(195, 232, 248, 0.34)"
                strokeWidth="2.2"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
              <polyline
                points={RIGHT_SOCKET_RIM}
                fill="none"
                stroke="rgba(238, 249, 255, 0.88)"
                strokeWidth="1.2"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
              {progress && <SocketBreakawaySpark side="right" progress={progress} />}
            </g>
          )}
        </svg>
      </div>
    </div>
  );
}
