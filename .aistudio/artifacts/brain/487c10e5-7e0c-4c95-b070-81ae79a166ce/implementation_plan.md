# Rewind — Kinetic Polarity-Flip Landing Page & Pure-DOM Monitoring Console

Rewind is being rebuilt as a 60 FPS, unlocked-scroll kinetic landing experience powered by HTML5 2D Canvas, SVG, and Framer Motion, seamlessly linked into a pure-DOM Linear-style Monitoring Console with all Three.js/WebGL overhead removed across the entire application.

## User Review & Critical Decisions

> [!IMPORTANT]
> All three architectural and experiential decisions were confirmed during discovery and govern the build below.

- **Confirmed Decision 1 — Full Backend & Console Continuity**: Primary CTAs (`Get Started`, `Try Live Sandbox`, `Deploy Rewind`, and Console Preview actions) connect directly to the existing Monitoring Console, Auth flows, MCP Device Linking, Olostep web-provider runtime, Safety Rules, and live Express SSE backend.
- **Confirmed Decision 2 — Zero Three.js Across the Entire App**: Three.js and WebGL shaders are removed completely from both the landing page and the Monitoring Console. The landing page uses lightweight HTML5 2D Canvas strictly for the Hero glass shatter and background falling glass dust, while all sections below the hero and the full Monitoring Console run on crisp DOM, SVG, and Framer Motion springs locked at 60 FPS.
- **Confirmed Decision 3 — Visual-Only Kinetic Experience**: All glass fractures, shatters, reverse-time rewinds, and checkpoint snap-backs are purely visual with no synthesized audio.

---

## 1. Overview & Core Concept

- **What It Does**: Rewind provides transactional undo, atomic checkpointing, and sandboxed ghost-execution middleware for AI agents via an MCP Server, TypeScript SDK, and live Monitoring Console. The landing page makes that safety guarantee physically tangible from the first second: visitors physically fracture and shatter a light frosted-glass pane—watching state corrupt and snap backward into pure white typography on obsidian black—before interactively testing live destructive agent mutations, scrubbing time backward, inspecting the branching ghost-execution loop, and copying drop-in MCP/SDK snippets.
- **Target Audience / Persona**: AI systems engineers, MCP tool builders, and staff platform engineers running autonomous coding, database, filesystem, or web-research agents against sensitive production infrastructure.
- **Key Value**: Zero scroll-hijacking, zero bloated marketing copy, and immediate interactive proof that destructive tool calls (`db.drop`, `.env.production` overwrites, duplicate charges) are intercepted and rolled back in milliseconds without data loss.

---

## 2. User Experience & Visual Design

### Key User Flows

1. **Hero Stage — Polarity-Flip Glass Shatter (`CP #00`)**:
   - **Immediate Availability**: Sticky minimal top navbar (`Rewind` wordmark, `Sandbox`, `Architecture`, `Docs`, and `Get Started`), 1-line subheadline, primary CTAs (`Install MCP Server` / `Try Live Sandbox`), and native page scrolling are unlocked from millisecond zero.
   - **Idle Light Frosted Glass Pane**: Centered on `#050505` black, an HTML5 2D Canvas renders a physical frosted silver-white glass pane (`rgba(235, 240, 248, 0.92)`) with a subtle radial sheen, procedural micro-grain noise texture, crisp `1px` bright specular rim, cursor-following specular highlight, and bold dark `#09090B` `"REWIND"` display typography. Below the pane sits a quiet monospace prompt: `[ CLICK GLASS TO BREAK · 0/3 ]`.
   - **3-Click Deterministic Choreography**:
     - *Click 1*: Crisp radial spiderweb crack lines originate at exact pointer coordinates with a 2px impact shake and 2–3 tiny glass chips popping off (`1/3`).
     - *Click 2*: Branching secondary fracture web spreads across the pane with a brief red telemetry flash: `STATE DRIFT DETECTED · 2/3`.
     - *Click 3 (Shatter)*: The pane splits along pre-computed polygonal Voronoi/triangular shards and blasts outward into the obsidian void; the dark `"REWIND"` typography disappears naturally into `#050505`.
     - *Freeze Frame (~350ms)*: Shards suspend mid-air while the monospace HUD flashes red: `STATE CORRUPTED · 42 SHARDS DISPLACED`.
     - *The Rewind Pull (~650ms)*: HUD switches to crisp white/emerald (`REWINDING TO CHECKPOINT #00`) as a hairline progress bar scrubs *backward*. Large shards splinter into ~250 fine luminous micro-fragments that snap inward with spring easing onto exact pixel coordinates of `"REWIND"` sampled via an offscreen 2D canvas.
     - *Final Polarity Lock (~150ms)*: Micro-fragments crossfade into razor-sharp pure white (`#FFFFFF`) `"REWIND"` typography directly on pure black. The light glass pane is gone. HUD settles on `STATE RESTORED (14ms) · CHECKPOINT #00 VERIFIED` with a subtle `[ REPLAY SHATTER ]` trigger.
   - **No-Click 30% Scroll Fallback**: If a visitor scrolls past 30% of the hero without clicking the glass, the shatter-and-rewind sequence automatically triggers smoothly so the suspended glass specks release for downstream scroll continuity.

2. **Global Scroll Continuity — Falling Glass Dust & Pinned Checkpoint Rail**:
   - A fixed full-viewport HTML5 2D Canvas (`pointer-events: none`, `z-0`) carries ~80 tiny luminous leftover glass specks suspended after the shatter, drifting downward proportional to scroll velocity.
   - Specks act purely as structural light accents—never forming text or UI. As each section enters the viewport, nearby specks gently gravitate toward and trace the `1px` top border and corner reticles of the active smoked-glass card while igniting the active node on a pinned right-edge **Checkpoint Rail** (`CP #00` → `CP #01` → `CP #02` → `CP #03` → `CP #04`), which also supports click-to-scroll navigation.

3. **Section 1 (`CP #01`) — The Live Agent Sandbox**:
   - Wide dark smoked-glass split console card framed with delicate corner reticles.
   - *Left Panel*: 3 destructive agent tool-call triggers (`db.drop("prod_users")`, `fs.overwrite(".env.production")`, `stripe.charge(duplicate: true)`).
   - *Right Panel*: Monospace live JSON/record state inspector showing healthy emerald production records.
   - *Mutation & Scrub Payoff*: Triggering any destructive call immediately fractures and flashes affected records crimson with a `STATE CORRUPTED · UNCOMMITTED MUTATION` status indicator. Dragging the bottom tactile **Rewind Scrubber** range slider backward—or clicking the one-click `Rewind State` button—interpolates and restores every corrupted line back to emerald green with an exact latency readout (e.g., `Rolled back in 11ms`).

4. **Section 2 (`CP #02`) — The Execution Loop (Interactive Branching SVG Timeline)**:
   - One interactive horizontal/branching SVG architecture diagram replacing generic multi-column feature grids, paired with 3 selectable stage controls:
     1. `01 / Ghost Execution`: Tool calls branch into a dashed shadow lane with zero blast radius on production.
     2. `02 / Atomic Checkpoints`: State transitions wrap into immutable verified nodes on the primary rail.
     3. `03 / Instant Rewind`: On drift or policy violation, the shadow branch flashes crimson and snaps cleanly back onto the last verified checkpoint node.
   - Selecting any step animates glowing dust specks traveling along the SVG paths, diverging into the red ghost branch, and snapping back onto the main checkpoint rail.

5. **Section 3 (`CP #03`) — Drop-In Integration & Interactive Console Peek**:
   - Balanced 2-column dark smoked-glass split (`items-stretch`):
     - *Left Column*: Compact dark code terminal with working **MCP Server** and **TypeScript SDK** tabs, clean 5-line integration snippets, and a working Copy button with confirmation state.
     - *Right Column*: Crisp Linear-style Monitoring Console preview displaying 4 live agent trace rows (tabular timestamp, tool name, unboxed semantic status). One row is flagged crimson (`MUTATION BLOCKED · prod_users`) with a working inline `Rewind` button that restores the row to emerald (`RESTORED · CP #08`), increments the restored counter, and links cleanly to open the full Monitoring Console.

6. **Section 4 (`CP #04`) — Closing CTA (The Callback) & Quiet Footer**:
   - Pure `#050505` black canvas with generous negative space and display headline: **"Let agents act. Never lose state."**
   - Primary CTA rendered as a **light frosted-glass button** (`Deploy Rewind`, dark `#09090B` text)—a direct physical callback to the hero's frosted glass pane—paired with a minimal outline button (`View GitHub / Docs`) and a quiet single-row footer with copyright and monospace status (`ALL CHECKPOINTS NOMINAL`).

7. **Full Monitoring Console (Pure-DOM Linear-Style Workspace)**:
   - Clicking `Get Started`, `Deploy Rewind`, or `Open Full Console` transitions cleanly into the Monitoring Console without any WebGL mount.
   - Renders a sleek pure-DOM/SVG interactive checkpoint timeline rail, live Pre-State vs. Post-State JSON diff inspector, `Simulate Rogue Agent` trigger, one-click `Rewind to Checkpoint`, live SSE backend stream, Olostep web-research session switcher, Connect MCP, Safety Rules, and Settings views.

### Visual Identity & Theme

- **Aesthetic Direction**: Kinetic obsidian developer minimalism inspired by Linear—physical frosted glass contrast against razor-thin dark architectural surfaces.
- **Color Palette (Strict 60-30-10)**:
  - *60% Background (`--background`)*: Pure obsidian `#050505`.
  - *30% Surfaces & Typography*: Crisp white `#FAFAFA`, muted zinc `#71717A`, smoked-glass surfaces `rgba(255, 255, 255, 0.03)` with `backdrop-blur-md` and `1px solid rgba(255, 255, 255, 0.1)` specular hairlines. Hero glass pane & closing CTA callback use frosted silver-white `rgba(235, 240, 248, 0.92)` with dark `#09090B` ink.
  - *10% Functional State Colors*: Crimson `#EF4444` and Amber `#F59E0B` strictly for corrupted/drifting/blocked state; Emerald `#10B981` and pure White `#FFFFFF` strictly for verified/restored state. Zero generic purple/blue gradients.
- **Typography & Hierarchy**:
  - *Display & UI Sans*: `Plus Jakarta Sans` (`tracking-tight`, `text-wrap: balance`, weights 500–800) with optical dark-mode compensation.
  - *Telemetry, Timestamps, Checkpoints & Code*: `JetBrains Mono` with strict `tabular-nums`.
- **Top Bar Contract & Restraint**:
  - Strict 3-zone sticky header (`Rewind` single-element wordmark — `Sandbox`, `Architecture`, `Docs` single-line links — single `Get Started` button).
  - Unboxed text metadata with `·` separators rather than pill-badge clutter; state changes always pair color with explicit text labels (`STATE CORRUPTED`, `RESTORED`, `MUTATION BLOCKED`).
- **Motion & Latency Budgets**:
  - Compositor-only Framer Motion springs (`transform`, `opacity`), routine UI feedback under 150ms, and full `prefers-reduced-motion` support (instant polarity state switch with zero jarring motion when reduced motion is enabled).

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Pre-Cut Deterministic Voronoi Shatter + Offscreen Pixel Sampling on 2D Canvas**
  - *Chosen Approach*: Pre-generate ~42 clean polygonal shards tiling the glass pane around the 3rd impact point, animate deterministic ballistic dispersion for 350ms, subdivide shards into ~250 bright micro-fragments, and spring-interpolate them onto exact pixel coordinates of `"REWIND"` sampled once on an offscreen 2D canvas before crossfading to crisp DOM/Canvas `#FFFFFF` typography.
  - *Why*: Guarantees locked 60 FPS even on integrated GPUs and laptops with zero WebGL context startup delay, zero memory bloat, and razor-sharp HiDPI (`devicePixelRatio`) vector rendering.
  - *Alternatives Considered*: Keeping Three.js/WebGL or adding a heavy 2D physics engine (Matter.js) — rejected because deterministic kinematics + spring easing deliver tighter choreography at a fraction of the CPU/bundle cost.

- **Decision 2 — Unlocked Native Scroll & Dual-Canvas Separation**
  - *Chosen Approach*: Restore full native document scrolling (`overflow-y: auto`) on the landing page, isolating the hero shatter canvas inside the hero stage while running a lightweight ~80-speck fixed background canvas driven by scroll velocity and active section card bounding rects.
  - *Why*: Visitors can read, click CTAs, or jump straight to the Sandbox or Docs at millisecond zero without fighting scroll hijacking, while still enjoying unbroken kinetic continuity down the page.
  - *Alternatives Considered*: Scroll-hijacked locked viewport — explicitly rejected per the new specification.

- **Decision 3 — Full Pure-DOM Refactor of the Monitoring Console**
  - *Chosen Approach*: Remove Three.js completely across the app and upgrade the Monitoring Console timeline to a responsive interactive SVG/DOM checkpoint node rail docked above the live Pre-State / Post-State diff panel.
  - *Why*: Eliminates the ~600 KB Three.js bundle, removes software-WebGL fallback delays, and unifies the visual grammar between the landing page's smoked-glass cards and the live operational console.
  - *Alternatives Considered*: Keeping Three.js solely for `/app` — rejected per confirmed Phase 1 preference for pure 2D Canvas and DOM everywhere.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Component Diagram

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                           App Shell & Router                               │
│   (Native Scroll Landing Mode '/'  <──>  Full Console '/app' & Auth)       │
├─────────────────────────────────┬──────────────────────────────────────────┤
│   Landing Experience (60 FPS)   │   Monitoring Console & Backend Runtime   │
│                                 │                                          │
│ ┌─────────────────────────────┐ │ ┌──────────────────────────────────────┐ │
│ │ Fixed Falling Dust Canvas   │ │ │ Zustand Rewind Store + Live SSE Feed │ │
│ │ (~80 specks, scroll gravity,│ │ │  • Sessions (MCP Prod + Olostep Web) │ │
│ │  active card edge attraction│ │ │  • Real-time Checkpoints & Diffs     │ │
│ └──────────────┬──────────────┘ │ │  • Auth Session & Linked MCP Devices │ │
│                │                │ └──────────────────┬───────────────────┘ │
│ ┌──────────────▼──────────────┐ │                    │                     │
│ │ Sticky Minimal Navbar       │ │ ┌──────────────────▼───────────────────┐ │
│ │ + Pinned Checkpoint Rail    │ │ │ Pure-DOM Linear Monitoring Console   │ │
│ │   (CP #00 ──► CP #04)       │ │ │  • Interactive SVG Checkpoint Rail   │ │
│ └──────────────┬──────────────┘ │ │  • Pre/Post JSON State Diff View     │ │
│                │                │ │  • Simulate Rogue Agent + Rewind     │ │
│ ┌──────────────▼──────────────┐ │ │  • Connect MCP / Safety Rules / Auth │ │
│ │ CP #00 Hero Polarity-Flip   │ │ └──────────────────┬───────────────────┘ │
│ │  • 2D Canvas Frosted Glass  │ │                    │                     │
│ │  • 3-Click Crack & Voronoi  │ │ ┌──────────────────▼───────────────────┐ │
│ │  • Freeze -> Spring Rewind  │ │ │ Express Backend (/api/*)             │ │
│ │  • 30% Scroll Auto-Fallback │ │ │  • /api/events (SSE Kernel Stream)   │ │
│ ├─────────────────────────────┤ │ │  • /api/auth/* & /api/devices/*      │ │
│ │ CP #01 Live Agent Sandbox   │ │ │  • Olostep Proxy + Prompt Guard      │ │
│ │  • 3 Destructive Triggers   │ │ └──────────────────────────────────────┘ │
│ │  • Live JSON State Tree     │ │                                          │
│ │  • Tactile Rewind Scrubber  │ │                                          │
│ ├─────────────────────────────┤ │                                          │
│ │ CP #02 Execution Loop (SVG) │ │                                          │
│ │  • 3-Step Branching Diagram │ │                                          │
│ │  • Animated Ghost Dust Flow │ │                                          │
│ ├─────────────────────────────┤ │                                          │
│ │ CP #03 Integration + Peek   │ │                                          │
│ │  • MCP / SDK Copy Terminal  │ │                                          │
│ │  • 4-Row Inline Rewind List │ │                                          │
│ ├─────────────────────────────┤ │                                          │
│ │ CP #04 Frosted Callback CTA │ │                                          │
│ │  • Deploy Rewind + Footer   │ │                                          │
│ └─────────────────────────────┘ │                                          │
└─────────────────────────────────┴──────────────────────────────────────────┘
```

### Data Model & State

- **Hero Shatter State Machine (Local Canvas Controller + Lightweight React HUD Sync)**:
  - Phases: `idle (0/3)` → `cracked_1 (1/3)` → `cracked_2 (2/3)` → `shattering` → `frozen (350ms)` → `rewinding (650ms)` → `restored`.
  - Publishes a single lightweight event callback (`onShatterComplete`) that releases the ~80 suspended glass specks into the fixed background canvas, plus a `replay()` reset trigger.
- **Scroll & Active Section Registry**:
  - `IntersectionObserver` + passive scroll listener tracks the active checkpoint (`CP #00`–`CP #04`) and supplies the active section card's viewport bounding box via ref to the background 2D canvas loop (zero React re-renders during scroll frames).
- **Live Agent Sandbox State (`CP #01`)**:
  - Tracks clean baseline state tree (`prod_users`, `.env.production`, `stripe_ledger`), list of triggered destructive mutations, corruption timestamp, and scrub position `0..100` (`100` = corrupted tip, `0` = verified checkpoint). Dragging the scrubber smoothly interpolates corrupted fields back to healthy green and commits restoration on reaching `0` (or immediately via `Rewind State`).
- **Execution Loop State (`CP #02`)**:
  - Active step (`1 | 2 | 3`) driving SVG dash offsets, crimson ghost-branch highlight, animated dust packet traversal, and spring snap-back indicator on the main rail.
- **Integration & Console Peek State (`CP #03`)**:
  - Active code tab (`mcp | sdk`), clipboard copy feedback timer, and 4 interactive trace rows where clicking `Rewind` on the flagged `prod_users` row transitions its status from `MUTATION BLOCKED` to `RESTORED · CP #08` and updates the live restored counter.
- **Global App & Backend State (Existing Zustand Store, Cleaned of WebGL Uniform Bridge)**:
  - Preserves all live SSE runtime snapshots, Olostep web sessions, auth session hydration, linked MCP devices, safety rules, and checkpoint rollback handlers while removing unused Three.js uniform bridge plumbing.

### Interactive Component & State Mapping

| Interactive Zone | User Action | State Transition & Visual Result |
| :--- | :--- | :--- |
| **Hero Frosted Pane (`CP #00`)** | Clicks 1, 2, 3 (or scrolls >30%) | Crack webs at pointer → red drift flash → 42-shard Voronoi blast → 350ms freeze → 650ms reverse-scrub into ~250 sampled pixels → pure `#FFFFFF` `"REWIND"` lock + `[ REPLAY SHATTER ]`. |
| **Sticky Navbar & Checkpoint Rail** | Click `Sandbox`, `Architecture`, `Docs`, or `CP #00–#04` | Smooth native scroll to target section; `Get Started` opens Monitoring Console (`/app`). |
| **Live Agent Sandbox (`CP #01`)** | Click `db.drop`, `fs.overwrite`, or `stripe.charge` | Affected JSON lines flash/fracture red with `STATE CORRUPTED` status; dragging scrubber left or clicking `Rewind State` smoothly restores emerald green with millisecond latency readout. |
| **Execution Loop (`CP #02`)** | Select step `01`, `02`, or `03` | Animates glowing SVG dust packets along main rail, diverges into dashed red ghost branch, and snaps back to verified checkpoint node. |
| **Drop-In Integration (`CP #03`)** | Switch `MCP Server` / `TypeScript SDK`, click `Copy`, or click inline `Rewind` | Switches syntax snippet, copies to clipboard with confirmation, and turns flagged `prod_users` trace row emerald (`RESTORED · CP #08`) while incrementing console restore count. |
| **Closing Callback (`CP #04`)** | Click frosted `Deploy Rewind` or `View GitHub / Docs` | `Deploy Rewind` opens the full Monitoring Console (`/app`); secondary button jumps cleanly to the MCP/SDK Docs & Connect view. |
| **Full Monitoring Console (`/app`)** | Click checkpoint node, `Simulate Rogue Agent`, or `Rewind` | Pure-DOM/SVG checkpoint graph highlights selected step, shows Pre/Post JSON state diff, triggers live ghost-block simulation, and executes deterministic rollback. |

### Key Sequences & Integrations

- **Three.js Cleanup**: Remove Three.js canvas/shader modules and WebGL uniform bridge calls so zero WebGL contexts are ever allocated and `tsc --noEmit` + Vite production build stay lean and fast.
- **Preserved Backend Routes**: Keep `/api/events`, `/api/auth/*`, `/api/devices/*`, `/api/reset`, Olostep MCP upstream proxy, and prompt-injection guard untouched and fully reachable from the Console workspace.
