# Rewind — Linear-Identical UI Rewrite

A complete frontend wipe and rewrite that makes Rewind look, feel, and behave identically to **Linear (linear.app)**—built around flat obsidian surfaces, `1px` hairline borders, plain-English clarity for non-coders and engineers alike, a slim `220px` left sidebar, `40px` single-line activity rows, and a clean right-hand detail inspector.

## User Review & Critical Decisions

> [!IMPORTANT]
> This revised plan supersedes the earlier 3-column layout and aligns 100% with the exact Linear-identical specification:

- **Exact 2-Part Linear Shell**: Slim `220px` left sidebar (`#0B0B0D`) + locked `100vh` main workspace (`#101012`) separated by `1px solid #1F1F23` hairline borders—zero cards, zero shadows, zero gradients, and zero vertical page scroll.
- **Plain-English First, Code Optional**: Every activity row and the default `Summary` inspector tab use clear everyday language (`Read project files`, `Created login verification helper`, `Tried to delete legacy.ts`), while `JetBrains Mono` diffs stay tucked cleanly inside the optional `Code Diff` tab.
- **Default Landing State**: Opens on `Activity` with the `Website Auth Update` session active and row `07 · Tried to delete legacy.ts` selected so the paused protection flow is immediately understandable—while staying connected in the background to the live local SSE stream and offering `Simulate Connection` inside `Connect`.
- **Hybrid Live + Instant Local State**: Sample sessions (`Website Auth Update`, `Database Cleanup`) execute `Block & Undo`, `Allow Change`, `Rewind to This Step`, and session resets instantaneously in memory; `Safety Rules` toggles sync to `/api/policy` in the background while updating immediately; real incoming MCP events or `Simulate Connection` transition the workspace cleanly from `● Sample Mode` to green `● Connected`.
- **Keyboard Navigation & Reset**: Supports Linear-style `J`/`K` (and `↑`/`↓`) row navigation plus an inline **Reset** action whenever a session has been rewound or modified.
- **Complete Legacy Deletion**: All pre-existing frontend components, modals, helper modules, and stacked-card CSS will be deleted and rebuilt from scratch.

---

## 1. Overview & Core Concept

- **What It Does**: Shows everything an AI coding assistant has done in a clean Linear-style activity feed, automatically saves restore points before changes, pauses risky deletions for one-click human approval, and lets anyone rewind mistakes to an earlier step without touching a terminal.
- **Target Audience / Persona**: Both technical engineers and non-technical builders using AI assistants (Claude Code, Antigravity, Cursor) who want Linear-caliber calm, clarity, and instant safety controls.
- **Key Value**: Strips away intimidating telemetry walls, nested cards, and jargon—turning AI safety and rollback into an effortless two-pane Linear workflow.

---

## 2. User Experience & Visual Design

### Key User Flows

1. **Left Navigation Sidebar (`220px`, `#0B0B0D`, `border-r border-[#1F1F23]`)**:
   - **Workspace Header (`44px`)**: Minimal geometric `RW` mark + `Rewind` + subtle status indicator (`● Connected` in `#27AE60` or `● Sample Mode` in `#8A8A93`).
   - **Primary Navigation (`13px`, `px-2 py-1`, `rounded-md`)**: `Activity` (default), `Connect`, and `Safety Rules`.
   - **Sessions List (`mt-6`)**: Muted `11px` uppercase `SESSIONS` label followed by `Website Auth Update` (active by default) and `Database Cleanup` (plus live session updates when an external MCP client connects).
   - **Sidebar Footer (`mt-auto p-3 border-t border-[#1F1F23]`)**: Quiet status line `Listening on localhost:4040`.
2. **Main Workspace Top Header (`44px`, `border-b border-[#1F1F23] px-5`)**:
   - **Left**: Active view title (`Activity`, `Connect`, or `Safety Rules`, `15px font-medium`) with subtle inline telemetry on Activity (e.g. `7 steps · 1 paused`).
   - **Right**: When in Sample Mode, one crisp Linear Indigo action button **`Connect Your AI`** (`#5E6AD2`) that jumps directly to `Connect`; when a session has been rewound or altered, a subtle quiet **`Reset`** action appears alongside it.
3. **View 1: `Activity` (Linear Issue List + `380px` Right Inspector)**:
   - **Left Pane (`flex-1 overflow-y-auto`)**: Single-line `40px` horizontal rows (`border-b border-[#1A1A1E] px-5 hover:bg-[#161619]`):
     - Left cluster: Step ID (`01`–`07`, `12px` `#52525B`, `tabular-nums`) · `8px` Status Dot (`#27AE60` Completed, `#38BDF8` Backup Saved, `#F59E0B` Paused, `#EF4444` Undone) · Plain-English title (`13px` `#F4F4F5`).
     - Right cluster: Target filename (`legacy.ts`, `12px` `#8A8A93`) + minimal indicator ONLY when a backup exists (`Backup #1`, `Backup #2`, `Backup #3`), an action is paused (`Needs Approval` in amber text), or a step was rolled back (`Undone` in muted red with strikethrough title).
   - **Right Inspector (`380px`, `border-l border-[#1F1F23] bg-[#0E0E10]`)**:
     - **Header (`px-5 py-4 border-b border-[#1F1F23]`)**: Plain-English step title (`15px font-medium`) and a minimal two-tab switcher directly below: `Summary` (default) | `Code Diff`.
     - **Body (`p-5 flex-1 overflow-y-auto space-y-5`)**:
       - `Summary`: Clean Linear-style key-value property rows (`Status`, `File`, `Why paused` or `What changed`, `Time`, `Restore point`) written in clear plain English.
       - `Code Diff`: Clean `JetBrains Mono` (`12px`) line-numbered diff with subtle emerald additions and muted red deletions.
     - **Sticky Footer (`p-4 border-t border-[#1F1F23]`)**:
       - On Paused step (`07`): **`Block & Undo`** (flat bordered `#1C1C21` button) and **`Allow Change`** (`#5E6AD2` Linear Indigo button).
       - On Backup step (`03`, `04`, `06`): **`Rewind to This Step`**, which immediately marks all subsequent steps `Undone` with muted red dots and strikethrough titles.
4. **View 2: `Connect` (Ultra-Clean Setup, `max-w-xl mx-auto pt-12 px-6`)**:
   - Heading `Connect your AI assistant` (`16px font-medium`) and plain-English subtitle `Rewind runs quietly in the background and saves automatic backups while your AI works.` (`13px text-[#8A8A93]`).
   - Minimal segmented selector (`Claude Code` | `Antigravity` | `Cursor` | `Other`).
   - Single flat setup box (`bg-[#141417] border border-[#1F1F23] rounded-md p-3`) displaying `npx @rewind-dev/init` (with client-specific flag or default) and a crisp **`Copy`** button.
   - Collapsible **`Show manual JSON config`** disclosure—closed by default so non-coders never confront raw JSON unless expanded, revealing exact config path and copyable JSON snippet.
   - Live connection line (`● Waiting for connection...` or green `● Connected`) with a subtle **`Simulate Connection`** test link that toggles live connected mode immediately across the entire app.
5. **View 3: `Safety Rules` (Linear Settings List, `max-w-xl mx-auto pt-12 px-6 divide-y divide-[#1F1F23]`)**:
   - Three clean rows with accessible switches:
     - `Automatic backups` — `Save a restore point before your AI edits or creates files` (`ON`)
     - `Ask before deleting` — `Pause and ask your approval before deleting files or data` (`ON`)
     - `Auto-undo on errors` — `Rewind automatically if tests or checks fail` (`OFF`)

### Visual Identity & Theme (Exact Linear Dark Tokens)

- **Surfaces**: `#0B0B0D` sidebar & outer frame, `#101012` main workspace, `#0E0E10` right inspector, `#141417` input/code surface, `#161619` row hover, `#1C1C21` active row.
- **Borders**: Strict `1px solid #1F1F23` structural dividers and `#1A1A1E` list dividers—zero drop shadows, zero rounded-2xl cards, zero gradients.
- **Typography**: `Inter` across all navigation, headings (`15px`–`16px`), rows (`13px`), metadata (`12px`), and section labels (`11px` uppercase); `JetBrains Mono` (`12px`) strictly inside `Code Diff` and CLI/JSON setup snippets; `tabular-nums` on all step numbers and counts.
- **Accent & Semantic Dots**: Linear Indigo `#5E6AD2` sparingly for primary buttons and active toggles; crisp `8px` status circles (`#27AE60` green, `#38BDF8` blue, `#F59E0B` amber, `#EF4444` muted red) always accompanied by clear text states in the row/inspector.

### Interactive Feedback & Motion

- Transitions settle within `120ms–150ms` (color/background/opacity only, respecting `prefers-reduced-motion`).
- Instant visual confirmation for `Copy` (`Copied` state for 1.8s), `Block & Undo` (marks step undone and resolves pause), `Allow Change` (marks step completed and clears pause), `Rewind to This Step` (strikes through downstream steps and updates header counter), `Simulate Connection` (flips workspace status to green `● Connected`), and rule toggles.

---

## 3. Key Product Decisions & Trade-Offs

- **Linear 2-Pane Split vs. 3-Column Observability Grid**
  - *Chosen Approach*: Adopt Linear's signature `220px` sidebar + full-width `40px` issue list + `380px` right detail inspector inside a locked `100vh` frame.
  - *Why*: Eliminates visual crowding and makes every action scannable in one horizontal glance, matching Linear's unmistakable calm hierarchy.
  - *Alternatives Considered*: Keeping 3 simultaneous panes + top tabs—rejected because it forces technical clutter onto non-technical users.
- **Plain-English `Summary` Default with Optional `Code Diff` Tab**
  - *Chosen Approach*: Default the inspector to plain-English key-value properties (`Status`, `File`, `Why paused`), keeping monospace diffs one click away in `Code Diff`.
  - *Why*: Immediately communicates *what happened and why it matters* without forcing users to parse unified diff hunks first.
- **Collapsible Manual JSON in `Connect`**
  - *Chosen Approach*: Present a single `npx @rewind-dev/init` command box up front and tuck raw JSON behind a closed `Show manual JSON config` disclosure.
  - *Why*: Preserves zero-friction onboarding while still giving power users exact per-client JSON configs (`Claude Code`, `Antigravity`, `Cursor`, `Other`).

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Component Diagram

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                      Linear App Shell (Locked 100vh)                       │
│ ┌──────────────────────┐ ┌───────────────────────────────────────────────┐ │
│ │ Sidebar (220px)      │ │ Main Workspace (#101012)                      │ │
│ │ - RW Rewind · Status │ │ ┌───────────────────────────────────────────┐ │ │
│ │ - Activity           │ │ │ Top Header (44px): Title · Count | Action │ │ │
│ │ - Connect            │ │ └───────────────────────────────────────────┘ │ │
│ │ - Safety Rules       │ │                                               │ │
│ │                      │ │ Active View:                                  │ │
│ │ SESSIONS             │ │ ┌───────────────────────┬───────────────────┐ │ │
│ │ - Website Auth Update│ │ │ Activity List         │ Inspector (380px) │ │ │
│ │ - Database Cleanup   │ │ │ 40px single-line rows │ Title             │ │ │
│ │                      │ │ │ ID · 8px Dot · Title  │ Summary|Code Diff │ │ │
│ │ ──────────────────── │ │ │ Filename · Backup/Ask │ Key-Value / Diff  │ │ │
│ │ localhost:4040       │ │ │ (J/K keyboard nav)    │ Sticky Action Bar │ │ │
│ └──────────────────────┘ │ └───────────────────────┴───────────────────┘ │ │
│                          │   OR  Connect (max-w-xl centered setup)       │ │
│                          │   OR  Safety Rules (max-w-xl 3-row toggles)   │ │
│                          └───────────────────────────────────────────────┘ │
└────────────────────────────────────────┬───────────────────────────────────┘
                                         │
                  ┌──────────────────────┴──────────────────────┐
                  ▼                                             ▼
┌────────────────────────────────────┐    ┌──────────────────────────────────┐
│ Client Session & Rules Store       │    │ Express Backend (SSE + REST)     │
│ - Website Auth Update (7 steps)    │◄──►│ - GET  /api/events (SSE stream)  │
│ - Database Cleanup (5 steps)       │    │ - PATCH /api/policy (Rule sync)  │
│ - Connection Mode (Sample/Live)    │    │ - Live MCP status detection      │
│ - Keyboard Navigator (J/K, Arrows) │    └──────────────────────────────────┘
└────────────────────────────────────┘
```

### Data Model & State

- **Sessions**: Two clean built-in sessions (`Website Auth Update` with 7 plain-English steps and `Database Cleanup` with 5 plain-English steps), each holding step IDs, `completed | backup | paused | undone` statuses, backup numbers, plain-English titles, target filenames, full paths, plain-English summary properties (`statusLabel`, `whyPaused` / `whatChanged`, `timestamp`), and structured diff lines for the `Code Diff` tab.
- **Connection State**: Tracks `isConnected` (either via real SSE activity from `/api/events` or toggled via `Simulate Connection` in `Connect`), connected client label (`Claude Code`, `Antigravity`, `Cursor`, `Other`), and live listening address (`localhost:4040`).
- **Safety Rules State**: Three toggleable settings (`autoBackup: true`, `askBeforeDeleting: true`, `autoUndoOnError: false`) synchronized to `/api/policy` on toggle without blocking UI responsiveness.

### Interactive Component & State Mapping

- **Sidebar Navigation & Session Switcher**: Clicking `Activity`, `Connect`, or `Safety Rules` switches the active view instantaneously; clicking a session switches the active session, resets selection to its paused step (or latest step), and ensures the `Activity` view is active.
- **Activity Rows & Keyboard Navigation**: Clicking any `40px` row or pressing `J`/`K` / `↑`/`↓` updates `selectedStepId` and highlights the row with `#1C1C21`.
- **Inspector Actions**:
  - `Block & Undo`: Marks the paused step `undone`, updates its status label to `Blocked and undone (file kept safe)`, and decrements the header paused count.
  - `Allow Change`: Promotes the paused step to `completed`, updates its status label to `Allowed by you`, and clears the paused badge.
  - `Rewind to This Step`: Marks every step after the selected backup step as `undone` (muted red dot + strikethrough title), updates header counts, and exposes a quiet `Reset` action in the top header to restore the session cleanly.
- **Connect Controls**: Switching client tabs updates the init command and collapsible manual JSON config path/content; `Copy` copies with iframe-safe clipboard fallback; `Show manual JSON config` smoothly expands/collapses the JSON block; `Simulate Connection` toggles between `Sample Mode` and green `Connected` across the sidebar, header, and Connect status line.
- **Safety Rules Switches**: Accessible `role="switch"` toggles update rule state instantaneously with Linear Indigo `#5E6AD2` active styling and fire a non-blocking `PATCH /api/policy` request.
