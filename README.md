<div align="center">

# ⏪ Rewind

**Git for AI Agents — Time-travel, instant undo, and safe replay.**

*Give any AI agent a safety net. Preview every action before it happens, pause risky changes for approval, and undo mistakes in one click.*

</div>

---

## 🔥 The Problem: Why Rewind Was Built

Currently, AI agents are **bolted onto software that was actually made for humans**—so they are bound to fail.

Human software assumes a person is at the wheel: someone who reads confirmations, notices when something looks off, and can manually fix a mistake. AI agents don't work like that. They move at machine speed, editing codebases, calling external APIs, charging payments, and provisioning cloud resources—and **they don't have a "Ctrl+Z."**

When an agent makes a mistake halfway through a 10-step task—hallucinates a file edit, deletes the wrong config, or triggers an unwanted API call—it leaves your workspace or external systems half-broken. Developers and teams are forced to:
- Manually untangle partial file edits and broken states
- Risk irreversible side effects (like accidental charges, emails, or deletions)
- Avoid giving agents real autonomy because the blast radius of a single error is too high

**Rewind solves this by turning every agent run into a safe, reversible transaction.**

```mermaid
flowchart LR
    A[🤖 Agent Plan] --> B{👻 Preview Mode}
    B -->|Looks Good| C[📸 Save Point]
    B -->|Unsafe / Error| R[⏪ Instant Undo]
    C --> D[⚙️ Run Step]
    D --> E{🛡️ Safety Gate}
    E -->|Approved| F[✅ Apply Changes]
    E -->|Failed / Rejected| G[🔄 Undo Everything]
    G --> C
```

---

## ✨ What Rewind Does

| Capability | What It Means for You |
| :--- | :--- |
| **📸 Automatic Save Points** | Captures a clean snapshot before every step so you can inspect exact before-and-after changes and jump back to any moment. |
| **🔄 One-Click Undo (LIFO Rollback)** | If step 7 fails, Rewind automatically undoes steps 6, 5, 4, 3, 2, and 1 in reverse order—leaving zero mess behind. |
| **🛡️ Safety Gates (Commit Barriers)** | Holds high-stakes actions (payments, deletions, external webhooks) in a waiting state until the full plan succeeds or a human approves. |
| **👻 Preview Mode (Ghost Mode)** | Lets the agent rehearse its entire plan in an isolated sandbox first, so you can review the outcome before touching real files. |
| **🌿 What-If Branching** | Fork from any save point to let agents test competing approaches side-by-side, then merge the winning result. |
| **🛡️ Built-In Guardrails** | Protects sensitive files (`.env`, keys, secrets), enforces spending/retry limits, and blocks hidden prompt-injection attacks from web content. |

---

## 🎯 Real-World Use Cases

- **Autonomous Coding Agents**: Let an agent refactor a multi-file codebase in Preview Mode, inspect the exact diff, and rewind instantly if tests fail.
- **Payments & Billing Automation**: Stage charges or refunds behind a Safety Gate so no money moves until every validation step passes or a human clicks approve.
- **Cloud & Infrastructure Provisioning**: Spin up resources with automatic cleanup—if a deployment step fails mid-flight, Rewind tears down everything created earlier in the run.
- **Parallel Agent Exploration**: Run two different agent strategies from the same save point in parallel, compare the results, and keep the best one.
- **Safe Web Research & Scraping**: Fetch external web data through built-in prompt-injection scanning so malicious hidden text can't hijack your agent.

---

## 👥 Who Is Rewind For?

- **AI Agent Builders & Startups**: Ship autonomous agents faster without building custom undo/rollback logic from scratch.
- **Engineering & DevTools Teams**: Give coding and ops agents safe access to real repositories and APIs with full auditability.
- **FinOps, E-Commerce & Operations Teams**: Automate workflows involving payments, webhooks, and provisioning with human-in-the-loop Safety Gates.
- **Security & Compliance Teams**: Enforce strict file-protection policies, spending caps, and complete step-by-step audit logs.

---

## 🚀 Quick Start

### 1. Install & Configure

```bash
npm install
cp .env.example .env.local
```

Add your keys to `.env.local`:

```env
GEMINI_API_KEY="your-gemini-key"        # Required for Gemini
NVIDIA_API_KEY=""                       # Optional: NVIDIA models
OLOSTEP_API_KEY=""                      # Optional: Web search & scraping
REWIND_MCP_TOKEN=""                     # Optional: Access token
```

### 2. Run Locally

```bash
npm run dev
```

### 3. Verify & Build

```bash
npm run lint
npm test
npm run test:conformance
npm run build
```

---

## ☁️ Deploy to Vercel

```bash
vercel --prod
```
