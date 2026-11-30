# AidMesh — Hackathon Submission Asset Checklist

**Project:** AidMesh  
**Event:** Google #BuildHybridAI Hackathon  

---

## 1. Submission Links & Placeholders
- [ ] **Repository URL:** `https://github.com/<your-username>/AidMesh` *(Replace with public repository URL)*
- [ ] **Live Hosted PWA URL:** `https://aidmesh-demo.web.app` *(Replace with deployed Firebase Hosting URL)*
- [ ] **Demo Video URL (3-4 mins):** `https://youtu.be/<your-video-id>` *(Upload demo following submission/DEMO_SCRIPT.md)*

---

## 2. Devpost Text & Media Assets
- [x] **Project Description:** Written in `submission/DEVPOST_DESCRIPTION.md`
- [x] **Technical Architecture:** Written in `submission/ARCHITECTURE.md`
- [x] **Demo Presentation Script:** Written in `submission/DEMO_SCRIPT.md`
- [x] **User Setup & Developer Guide:** Written in `README.md`
- [ ] **Screenshots Required for Devpost Gallery:**
  1. `screenshot_01_dashboard.png`: Operations Dashboard showing 3 sector shelters, occupancy telemetry, and audit trail.
  2. `screenshot_02_field_reporting_offline.png`: Field reporting screen with simulated offline blackout badge and extracted JSON fields.
  3. `screenshot_03_ai_diagnostics.png`: Hybrid AI diagnostics modal showing on-device Prompt API / Gemini Nano status.
  4. `screenshot_04_resource_matching.png`: Resource Matching Engine displaying the 50-packet transfer recommendation with calculation breakdown.
  5. `screenshot_05_allocation_pipeline.png`: Allocation Hub showing state transitions (Proposed ➔ Approved ➔ Dispatched ➔ Received).

---

## 3. Pre-Submission Quality Gate Verification
- [x] **Full Vitest Test Suite:** 18 test files passed (162 tests passed, 0 failed, 62 skipped).
- [x] **Live Firestore Emulator Security Rules:** 55 tests passed (55/55 passed).
- [x] **TypeScript Strict Check:** `npx tsc --noEmit` exits with 0 errors.
- [x] **Production Bundle Build:** `npm run build` succeeds cleanly with PWA service worker precache.
- [x] **Unit Compatibility & Normalization:** Dimensional guards active across all operations.
- [x] **Durable Offline Idempotency:** Operation ID token preservation verified.
- [x] **Zero-Guess Numeric Integrity:** Finite positive validation enforced at all boundaries.
- [x] **Privacy Guard:** Local-only extraction default active; raw observations excluded from cloud sync.
