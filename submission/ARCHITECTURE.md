# AidMesh — Technical Architecture & Safety Blueprint

**Version:** 2.6 Hybrid  
**Target:** Google #BuildHybridAI Hackathon  

---

## 1. System Overview & Architecture Diagram

```mermaid
flowchart TD
    subgraph Client [Browser PWA Client - Offline Capable]
        UI[React 19 UI & Dashboard]
        
        subgraph AI_Engine [Hybrid AI Extraction Engine]
            Detect{Prompt API Available?}
            Nano[Gemini Nano / window.ai]
            Fallback[Deterministic Rule Parser]
            PrivacyGate[Local-Only Privacy Guard]
        end
        
        subgraph Storage [Local Persistence Tier]
            DexieDB[(Dexie.js / IndexedDB)]
            Queue[Sync Queue with OperationId]
            AuditLocal[(Local Audit Ledger)]
        end
        
        subgraph Logistics [Resource & Allocation Engine]
            UnitNorm[Unit Normalizer & Dimension Guard]
            Matcher[Intelligent Supply-Demand Matcher]
            AllocService[Transactional Allocation Service]
        end
    end

    subgraph Cloud [Google Cloud & Firebase Infrastructure]
        FirebaseAuth[Firebase Auth]
        FirestoreDB[(Cloud Firestore DB)]
        SecurityRules[Firestore Security Rules]
        AuditCloud[(Append-Only Audit Ledger)]
    end

    UI --> Detect
    Detect -- Yes --> Nano
    Detect -- No --> Fallback
    Nano --> PrivacyGate
    Fallback --> PrivacyGate
    PrivacyGate --> DexieDB
    
    DexieDB --> UI
    DexieDB --> Queue
    DexieDB --> AuditLocal
    
    Matcher --> UnitNorm
    Matcher --> AllocService
    AllocService --> DexieDB
    
    Queue -- Online Reconnect --> SecurityRules
    SecurityRules --> FirestoreDB
    AuditLocal -- Create-First Sync --> AuditCloud
```

---

## 2. Core Subsystems

### A. Local AI & Privacy Boundaries
- **Default Mode (`local_only`):** 100% of field observation processing occurs in the client browser. No prompt text or raw observations are transmitted over the network.
- **Chrome Prompt API:** Utilizes `window.ai.languageModel` for fast local token streaming with structured JSON output enforced.
- **Deterministic Rule Parser:** Activates automatically if Gemini Nano is downloading, unavailable, or throws a timeout.
- **Privacy Guard:** Replaces raw field descriptions during sync with standardized structured summaries (`"[Privacy-Protected] Confirmed request: 120 packets of food packets (Urgency: critical)"`) unless explicitly vetted.

### B. Offline Data Persistence & Synchronisation
- **Database:** IndexedDB managed via Dexie 4.x with explicit stores for `reports`, `inventory`, `shelters`, `allocations`, `auditLogs`, and `syncQueue`.
- **Claim-First & Versioned Writeback:** Prevents stale local reads from overwriting concurrent updates during sync.
- **Create-First Audit Log Sync:** Dedicated idempotent sync engine for audit events that uses create-first writes to respect immutable author-scoped rules.

### C. Resource Matching & Allocation Engine
- **Matching Algorithm:**
  1. Filters valid, confirmed demand reports (`status in ['validated', 'synced']`, `needsClarification === false`, `isStrictPositiveQuantity(qty)`).
  2. Deduplicates repeated submissions using a 10-minute sliding window.
  3. Sorts demands by humanitarian urgency (Critical: 100, High: 75, Medium: 50, Low: 25).
  4. Identifies eligible source shelters holding surplus (`availableQuantity > 0`, non-damaged, non-expired, and dimension-compatible).
  5. Ranks sources by surplus volume and Haversine distance.
  6. Computes transfer quantity and remaining shortage.
- **Unit Compatibility Matrix:**
  - Categorizes units by measurement dimension: `mass` (kg, g, lb), `volume` (L, ml, gal), `count` (packets, units, kits), `length` (m, ft).
  - Strictly rejects cross-dimension operations (e.g. reserving milliliters against kilograms).

### D. Inventory Accounting & Concurrency Control
- **Invariant:** $\text{totalQuantity} \ge \text{allocatedQuantity} + \text{availableQuantity}$
- **Transactions:** Local mutations execute within atomic Dexie read-write transactions.
- **Idempotency:** Stable `operationId` tokens accompany approval, rejection, cancellation, dispatch, and receipt operations.
- **Security Rules:** Firestore rules enforce role-based access control and mathematical quantity bounds ($0 \le \text{qty} < 10^9$).
