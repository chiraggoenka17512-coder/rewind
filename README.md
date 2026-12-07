<div align="center">

# ⏪ Rewind

**Git for AI Agents — Time-travel, LIFO rollback, and deterministic replay.**

[![Node.js](https://img.shields.io/badge/Node.js-24.x-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5+-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vercel](https://img.shields.io/badge/Deploy-Vercel-000000?style=flat-square&logo=vercel&logoColor=white)](https://vercel.com/)

*Wrap any AI agent in a transactional kernel. Snapshot every step, rehearse in Ghost Mode, hold side effects behind commit barriers, and rewind mistakes in one click.*

</div>

---

## ⚡ Why Rewind?

AI agents don't just chat—they **mutate files, call external APIs, and trigger side effects**. One bad tool call mid-flight can leave a workspace or database half-broken.

Rewind turns agent execution into an **ACID-style transaction**:

```mermaid
flowchart LR
    A[🤖 Agent Plan] --> B{👻 Ghost Mode}
    B -->|Dry Run OK| C[📸 Checkpoint]
    B -->|Unsafe / Error| R[⏪ Instant Abort]
    C --> D[⚙️ Execute Tool]
    D --> E{🛡️ Commit Barrier}
    E -->|Approved| F[✅ Commit Side Effects]
    E -->|Failed / Rejected| G[🔄 LIFO Rollback]
    G --> C
```

---

## ✨ Core Capabilities

| Feature | What It Does |
| :--- | :--- |
| **📸 State Checkpoints** | Snapshots workspace & runtime state at every step with full diff inspection. |
| **🔄 LIFO Rollback** | Automatically unwinds completed side effects in reverse order on failure. |
| **🛡️ Deferred Commit Barriers** | Holds destructive or external actions until the entire plan succeeds or a human approves. |
| **👻 Ghost Mode Rehearsal** | Dry-runs agent plans in an isolated copy-on-write layer before touching real state. |
| **🌿 Time-Travel Branching** | Fork execution from any historical checkpoint to test alternative paths safely. |
| **🔌 MCP Gateway** | Exposes transactional tools over `/mcp` and `/api/*` with multi-tenant Bearer auth. |

---

## 🏗️ Architecture

```text
├── api/                 # Vercel serverless entrypoint (api/index.ts)
├── cli/                 # Rewind CLI & conformance runner (cli/rewind.ts)
├── contracts/           # JSON schemas for transactional tool contracts
├── sdk/                 # TypeScript & Python SDKs + framework adapters
├── server/              # Transactional kernel, CoW workspace, auth, LLM & MCP providers
├── src/                 # React 19 + Vite + Three.js monitoring & time-travel UI
├── rewind.config.json   # Runtime policy (retries, depth, lease TTL, approval gates)
└── vercel.json          # Vercel build & /api + /mcp routing
```

---

## 🚀 Quick Start

### 1. Install & Configure

```bash
npm install
cp .env.example .env.local
```

Add your keys to `.env.local`:

```env
GEMINI_API_KEY="your-gemini-key"        # Required for Gemini (@google/genai)
NVIDIA_API_KEY=""                       # Optional: NVIDIA NIM models
OLOSTEP_API_KEY=""                      # Optional: Olostep web scraping/search
REWIND_MCP_TOKEN=""                     # Optional: Bearer token for /mcp & /api/*
```

### 2. Run Locally

```bash
npm run dev
```

### 3. Verify & Build

```bash
npm run lint              # TypeScript typecheck
npm test                  # Unit tests (kernel, auth, providers, routing)
npm run test:conformance  # SDK & tool contract conformance suite
npm run build             # Production build -> dist/
```

---

## ☁️ Deploy to Vercel

Pre-configured via `vercel.json` (`dist/` static frontend + `api/index.ts` serverless backend):

```bash
vercel --prod
```
