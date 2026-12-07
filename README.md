<div align="center">

# ⏪ Rewind

**Git for AI Agents — Time-travel, instant undo, and safe replay.**

*Give any AI agent a safety net. Preview every action before it happens, pause risky changes for approval, and undo mistakes in one click.*

</div>

---

## ⚡ Why Rewind?

AI agents don't just answer questions—they **edit files, send requests, and change real systems**. A single mistake halfway through a task can leave your project or data half-broken.

Rewind makes every agent action **safe and reversible**:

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

| Feature | How It Helps |
| :--- | :--- |
| **📸 Automatic Save Points** | Saves a snapshot before every step so you can see exactly what changed and jump back anytime. |
| **🔄 One-Click Undo** | If something goes wrong, Rewind automatically undoes every step in reverse order—no manual cleanup. |
| **🛡️ Safety Gates** | Holds big or irreversible actions (like payments or deletions) until the plan succeeds or you approve them. |
| **👻 Preview Mode (Ghost Mode)** | Lets the agent practice its entire plan in a safe sandbox first, without touching your real files. |
| **🌿 What-If Branching** | Try two different approaches from any save point side-by-side, then keep the best one. |
| **🛡️ Built-In Protection** | Automatically blocks hidden prompt attacks and keeps sensitive files (like `.env` and keys) off-limits. |

---

## 🧭 How It Works

1. **Practice First**: The agent tests its plan in Preview Mode so you can see what it wants to do.
2. **Save at Every Step**: Each action creates a clean save point with a clear before-and-after view.
3. **Hold Risky Actions**: Anything sensitive waits at a Safety Gate until you say go.
4. **Rewind Anytime**: Hit undo to roll back a single step—or the entire run—and try a different path.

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
