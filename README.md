# Rewind

**Transactional execution runtime and MCP gateway for AI agents** — featuring state checkpoints, LIFO rollback, deferred commit barriers, Ghost Mode rehearsal, and time-travel branching.

---

## Overview

AI agents operating in real-world environments often execute multi-step workflows that mutate files, call external APIs, or trigger side effects. When an agent makes a mistake mid-flight, recovering cleanly is hard.

**Rewind** wraps agent execution in a transactional kernel:
- **State Checkpoints & Time-Travel**: Snapshot workspace and runtime state at every step, inspect diffs, and rewind to any prior checkpoint.
- **LIFO Rollback & Compensation**: Automatically unwinds completed side effects in reverse (Last-In, First-Out) order when a step fails or is aborted.
- **Deferred Commit Barriers**: Hold external or destructive actions behind a commit barrier until the full plan succeeds or human approval is granted.
- **Ghost Mode Rehearsal**: Dry-run agent plans in an isolated rehearsal layer before committing real changes.
- **Branching**: Fork execution from any checkpoint to explore alternative paths safely.
- **MCP Gateway & Multi-Model Support**: Expose transactional tools over `/mcp` and `/api/*` with support for Gemini (`@google/genai`), NVIDIA NIM, and Olostep.

---

## Tech Stack

- **Frontend**: React 19, Vite, Tailwind CSS, Framer Motion, Three.js, Zustand
- **Backend / Runtime**: Express, TypeScript (`tsx`), Node.js 24.x
- **Deployment**: Vercel (`api/index.ts` serverless function + `dist/` static build)

---

## Project Structure

```text
├── api/                 # Vercel serverless entrypoint (api/index.ts)
├── cli/                 # Rewind CLI (cli/rewind.ts)
├── contracts/           # Runtime & tool contracts
├── public/              # Static assets
├── sdk/                 # Rewind SDK
├── server/              # Transactional kernel, auth, LLM & MCP providers
├── src/                 # React + Vite frontend
├── server.ts            # Local Express server
├── rewind.config.json   # Runtime policy configuration
├── vercel.json          # Vercel routing & build configuration
└── package.json
```

---

## Getting Started

### Prerequisites

- **Node.js** 22+ (24.x recommended)
- **npm** (or **bun**)

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment variables

Copy `.env.example` to `.env.local` and fill in your keys:

```bash
cp .env.example .env.local
```

Key variables:
- `GEMINI_API_KEY` — Required for Gemini API calls
- `NVIDIA_API_KEY` — Optional, for NVIDIA NIM OpenAI-compatible models
- `OLOSTEP_API_KEY` — Optional, for Olostep web scraping/search/crawling
- `REWIND_MCP_TOKEN` / `REWIND_TENANTS` — Optional Bearer token(s) for `/mcp` and `/api/*`

### 3. Run locally

```bash
npm run dev
```

### 4. Build & Test

```bash
# Typecheck
npm run lint

# Run unit tests
npm test

# Run conformance suite
npm run test:conformance

# Production build
npm run build
```

---

## Deploying to Vercel

This repository is configured for Vercel out of the box via `vercel.json`:
- Builds the frontend with `npm run build` into `dist/`
- Routes `/api/*` and `/mcp/*` to `api/index.ts`

```bash
vercel --prod
```
