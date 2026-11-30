# AidMesh — Humanitarian Relief Intelligence When Infrastructure Fails

> **Google #BuildHybridAI 2026 Hackathon Submission**  
> *Offline-First Disaster Relief Operations Platform powered by Chrome On-Device Gemini Nano / Prompt API, Firebase AI Logic, Cloud Firestore, and Dexie IndexedDB.*

---

## 1. Executive Summary

In humanitarian emergencies (hurricanes, earthquakes, floods), cellular towers and power grids are often the very first assets to fail. Field volunteers and shelter medics are left disconnected, forced to write paper tallies while relief supplies sit stranded in nearby logistics warehouses.

**AidMesh** bridges this gap:
1. **Offline Field Capture**: Volunteers capture unstructured observations (text or dictated speech) completely offline.
2. **On-Device Hybrid AI Extraction**: The Chrome Prompt API (Gemini Nano) and Firebase AI Logic execute locally with sub-300ms latency and 0 bytes transmitted.
3. **Deterministic Schema & Numeric Validation**: Every field is strictly checked against typed schemas. Unconfirmed quantities are never guessed.
4. **Resilient Local Persistence**: Reports, inventory, and pending operations persist in IndexedDB via Dexie with stable idempotency keys and transactional integrity—guaranteeing zero data loss on page refresh or browser restart.
5. **Intelligent Cross-Shelter Matching**: When connectivity is restored, records synchronize to Cloud Firestore. Deterministic supply-demand math calculates exact deficits and surplus transfers without double-deduction.
6. **Mandatory Human-in-the-Loop Approval**: AidMesh strictly separates recommendations from confirmed allocations. Stock transfers require explicit human coordinator authorization and execute with transactional inventory locking to prevent overselling.

---

## 2. System Architecture

```mermaid
flowchart TD
    subgraph Disconnected Field Environment ["Disconnected Field Environment (Offline)"]
        Vol[Field Volunteer / Medic] -->|Unstructured Text| UI[AidMesh Responsive PWA UI]
        UI -->|On-Device Extraction| AI[Chrome Prompt API / Gemini Nano]
        AI -.->|Fallback if Unavailable| RuleEngine[Deterministic Offline Rule Parser]
        AI -->|Structured JSON Output| Validator[Schema Validator & Numeric Guard]
        RuleEngine -->|Validated Fields| Validator
        Validator -->|Local Transactions| IDB[(Dexie IndexedDB Storage)]
        IDB --> Queue[Offline Sync Queue with Stable OperationId]
    end

    subgraph Network Reconnection Gateway ["Network Reconnection Gateway"]
        Queue -->|Auto-Sync on Reconnect| SyncEngine[Bidirectional Sync Engine]
    end

    subgraph Regional Cloud & Command ["Regional Cloud & Command (Online)"]
        SyncEngine -->|RBAC Security Rules| Firestore[(Cloud Firestore Database)]
        Firestore --> Matcher[Resource Matching Engine & Dimension Guard]
        Matcher -->|Rank by Urgency & Distance| Recs[Proposed Transfer Recommendations]
        Recs --> Coordinator[Human Regional Coordinator]
        Coordinator -->|Mandatory Approval| Approval[Atomic Inventory Reservation]
        Approval --> Audit[Append-Only Cloud Audit Ledger]
    end
```

---

## 3. Quick Start & Prerequisites

### Prerequisites
- Node.js 18+ (tested on Node v20/v22)
- npm 10+
- Modern Chromium browser (Chrome 128+ recommended for on-device Gemini Nano Prompt API)

### Installation & Local Setup

```bash
# 1. Clone repository
git clone https://github.com/<your-username>/AidMesh.git
cd AidMesh

# 2. Install dependencies
npm install

# 3. Configure environment variables (optional for demo mode)
cp .env.example .env.local

# 4. Launch local development server
npm run dev
```

Visit `http://localhost:5173` in your browser. AidMesh starts immediately in **Demo & Offline-First Mode** with realistic initial disaster data pre-seeded in IndexedDB.

---

## 4. Testing & Verification Commands

AidMesh includes a comprehensive test suite covering numeric integrity, offline sync, idempotency, unit compatibility, and live Firestore security rules:

```bash
# Run all unit, integration, and safety tests (18 test files, 162 passing tests)
npm test

# Run live Firestore security rules tests against the Firebase emulator (55 tests)
npm run test:rules

# Run strict TypeScript typecheck (0 errors)
npx tsc --noEmit

# Run production build
npm run build
```

---

## 5. Deployment Guide (Firebase Hosting)

AidMesh is configured for single-command deployment to Firebase Hosting and Cloud Firestore:

```bash
# 1. Authenticate with Firebase CLI
npx firebase-tools login

# 2. Set your active Firebase project
npx firebase-tools use <your-project-id>

# 3. Build the production client
npm run build

# 4. Deploy Firestore security rules and static PWA hosting
npx firebase-tools deploy --only firestore:rules,hosting
```

---

## 6. Submission Documentation

- **Devpost Project Overview:** [`submission/DEVPOST_DESCRIPTION.md`](submission/DEVPOST_DESCRIPTION.md)
- **Technical Architecture Blueprint:** [`submission/ARCHITECTURE.md`](submission/ARCHITECTURE.md)
- **3-Minute Presentation Demo Script:** [`submission/DEMO_SCRIPT.md`](submission/DEMO_SCRIPT.md)
- **Submission Asset Checklist:** [`submission/SUBMISSION_CHECKLIST.md`](submission/SUBMISSION_CHECKLIST.md)
