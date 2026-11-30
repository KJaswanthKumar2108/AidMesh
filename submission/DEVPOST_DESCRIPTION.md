# AidMesh — Offline-First Hybrid AI Humanitarian Relief Platform

> **Intelligence when infrastructure fails.** Bridging disconnected field volunteers and regional logistics coordinators with on-device local AI extraction, deterministic fallbacks, and human-authorized resource matching.

---

## 1. Problem Statement

When natural disasters (earthquakes, floods, hurricanes) strike, communications infrastructure is among the first casualties. Cellular towers collapse, fiber lines are severed, and power grids fail. 

Field volunteers on the ground face chaotic realities:
- **Urgent, Unstructured Reports:** Volunteers take hasty notes or mental observations (e.g., *"Sector 4 gym roof leaking, 180 evacuees, need 120 food ration packets ASAP before nightfall"*).
- **No Internet Connectivity:** Cloud-only apps fail immediately, leaving volunteers stranded without ways to structure or relay data.
- **Supply-Demand Silos:** Regional coordinators lack real-time visibility into multi-shelter inventory balances, leading to severe misallocations (e.g. one shelter facing starvation while a neighbouring logistics hub holds surplus).
- **Hallucination & Automation Dangers:** Unchecked AI systems that hallucinate quantities or autonomously dispatch shipments can cause catastrophic humanitarian failures.

---

## 2. The Solution: AidMesh

**AidMesh** is an offline-first progressive web application designed specifically for disconnected disaster response. It pairs **on-device local AI (Chrome Prompt API / Gemini Nano)** with a **zero-guess deterministic rule engine**, **local IndexedDB persistence (Dexie)**, and **Cloud Firestore synchronization** with **atomic inventory accounting**.

AidMesh guarantees:
1. **Zero Data Loss in Field Blackouts:** Reports and allocation actions are stored locally first in Dexie/IndexedDB and queued with stable idempotency keys.
2. **Privacy & Sovereign Field Extraction:** Field observations are processed 100% on-device by default. Raw observation text never leaves the client in default `privacy_preserving` mode.
3. **Zero-Guess Numeric Integrity:** Unconfirmed or ambiguous quantities are never guessed. Only confirmed, finite, positive numbers enter allocation calculations.
4. **Intelligent Cross-Shelter Resource Matching:** Compares supply against demand across sectors, respects measurement dimension compatibility (mass, volume, count), and ranks transfers by urgency and proximity.
5. **Human-in-the-Loop Coordination:** AI recommends; human coordinators approve. No supplies leave a warehouse without explicit human authorization.

---

## 3. How It Works (End-to-End Workflow)

```
[Field Volunteer]
       │
       ▼ (Offline / No Signal)
[Raw Observation] ──► [On-Device Gemini Nano / Prompt API]
                            │ (Failure or Unsupported)
                            ▼
                   [Deterministic Rule Parser]
                            │
                            ▼
               [Structured Draft: Qty, Unit, Need]
                            │ (Human Review & Edit)
                            ▼
                 [Save to IndexedDB (Dexie)]
                            │
               ┌────────────┴────────────┐
               ▼                         ▼
         [Device Offline]          [Device Online]
         (Preserved in Queue)       (Syncs to Cloud Firestore)
                                         │
                                         ▼
                            [Regional Coordinator Hub]
                                         │
                                         ▼
                           [Intelligent Resource Matcher]
                                         │
                                         ▼
                         [Proposed Transfer Recommendation]
                                         │
                                         ▼ (Human Approval)
                         [Atomic Inventory Reservation]
                                         │
                         ┌───────────────┴───────────────┐
                         ▼                               ▼
                 [Dispatched from Origin]        [Received at Destination]
```

1. **Capture:** Field volunteer types or dictates an unstructured field note during a complete communications blackout.
2. **Extract:** On-device Chrome Prompt API / Gemini Nano parses the text into structured JSON. If unavailable or disabled, the deterministic parser extracts confirmed needs.
3. **Verify:** Volunteer reviews the extracted quantities and units on screen, edits if needed, and saves.
4. **Queue & Sync:** The report is saved to IndexedDB and queued. Upon reconnection, AidMesh synchronizes sanitized structured data to Cloud Firestore.
5. **Match:** Regional coordinators run the resource matcher, identifying surplus stock from nearby logistics hubs to satisfy shortages.
6. **Approve & Account:** The coordinator reviews the calculation breakdown and approves. Stock is atomically reserved.
7. **Dispatch & Receive:** Origin shelter dispatches the manifest; receiving shelter confirms on-site receipt (supporting full and partial receipts).
8. **Audit:** An append-only audit trail records every action for full accountability.

---

## 4. Key Features

- **Offline-First PWA Shell:** Installs directly on Android, iOS, ChromeOS, Windows, and macOS with service worker precaching.
- **On-Device Hybrid AI Architecture:** Uses Chrome Prompt API / Gemini Nano for local inference. Never transmits raw field observations in local-only mode.
- **Zero-Guess Numeric Safety:** Rejects NaN, Infinity, negative values, and fabricated quantities.
- **Unit Normalization & Dimension Guard:** Canonicalizes aliases (`kg`, `kilograms`, `lbs`, `liters`, `packets`) and rejects cross-dimensional mismatches (e.g. matching `ml` with `grams`).
- **Atomic Inventory Conservation:** Strictly enforces $\text{Total} \ge \text{Allocated} + \text{Available}$ across approve, reject, cancel, dispatch, and receive steps.
- **Durable Operation Idempotency:** Assigns stable `operationId` tokens to queued actions to prevent double-deduction on retries.
- **Hardened Role-Based Security:** Strict Firestore rules enforce coordinator authorization for approvals and volunteer boundaries for drafts.
- **Append-Only Immutable Audit Log:** High-integrity ledger tracking all critical transitions.

---

## 5. Technology Stack

- **Frontend & PWA:** React 19, TypeScript, Vite, Tailwind CSS v4, `vite-plugin-pwa` (Workbox)
- **Local Storage & Offline Queue:** Dexie.js (IndexedDB wrapper with transactional table operations)
- **AI & Inference:** Firebase AI Logic Web SDK (`PREFER_ON_DEVICE`), Chrome Prompt API (`window.ai.languageModel` / Gemini Nano), Deterministic Regex Parser
- **Cloud Backend:** Cloud Firestore, Firebase Authentication, Firebase Hosting
- **Quality Assurance:** Vitest, `@firebase/rules-unit-testing`, jsdom, fake-indexeddb

---

## 6. Real-World Hackathon Scenario

AidMesh includes a built-in, repeatable demonstration scenario:
- **Shelter 1 (Hope Haven, Zone A):** Houses 310 flood evacuees; needs **120 food packets**, has only **20 on hand** (Net deficit: **100 packets**).
- **Shelter 2 (Riverside Hub, Zone B):** Logistics staging warehouse holding **200 packets**; 150 reserved for local evacuees, **50 available for transfer**.
- **The Optimization:** AidMesh detects the surplus, generates an optimal 50-packet transfer recommendation, accounts for distance, and shows that **50 packets shortage** remains outstanding at Hope Haven after the transfer.
- **Human Gate:** The transfer remains pending until Coordinator Elena Rostova approves it.

---

## 7. Known Scope & Honest Limitations

- **Browser On-Device AI Availability:** Chrome Prompt API requires Chrome 128+ with Gemini Nano flags enabled. AidMesh gracefully falls back to its deterministic rule engine with full user disclosure.
- **Multi-Device Distributed Transactions:** In offline-first PWA mode without a custom backend server, concurrent cross-device writes are resolved at reconnect via Firestore version conflict checking rather than real-time distributed consensus.
