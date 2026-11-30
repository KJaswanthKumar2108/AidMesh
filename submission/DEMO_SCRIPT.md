# AidMesh — 3-Minute Hackathon Demo Script

**Target Time:** 3 minutes 30 seconds  
**Demo Persona Roles:** Field Volunteer (Sarah Jenkins) ➔ Regional Coordinator (Elena Rostova)  
**Setup:** Have the AidMesh PWA open in Chrome.

---

## Act 1: The Disaster Reality & Offline Field Reporting (0:00 - 1:15)

1. **The Hook (0:00 - 0:20):**
   - *"In a disaster, the first thing to fail is communication. When floods inundate a city, volunteers on the ground have no internet, yet they need to capture critical humanitarian needs immediately."*
   - Point to the **Header status**: Click **"Simulate Offline"** (the network pill turns red: **"Offline Blackout"**).

2. **Capturing an Unstructured Observation (0:20 - 0:50):**
   - Click the **"Offline Field Reporting"** tab.
   - Switch persona to **"Volunteer"** in the top-right role switcher.
   - Show the observation input field with the sample field note:
     > *"Severe ration shortage. Road access cut off at Sector 4 North bridge. 180 evacuees in gym, need 120 food ration packets ASAP before dinner."*
   - Click **"Extract Structured Report"**.
   - Note the extraction badge: Shows **Prompt API / Gemini Nano** (or **Deterministic Fallback Engine**). Highlight that **0 bytes left the device**—full local privacy.
   - Point out that **120 food packets**, **Critical urgency**, and **180 people affected** were extracted accurately without guessing.

3. **Submitting Offline (0:50 - 1:15):**
   - Click **"Submit & Queue for Sync"**.
   - Show the feedback: Report saved to **local IndexedDB**.
   - Look at the header: The sync badge displays **"1 Queued"**.
   - Click **"Reconnect"** on the simulated offline button.
   - Click the sync button: The item synchronizes immediately to Cloud Firestore.

---

## Act 2: Coordinator Hub & Cross-Shelter Matching (1:15 - 2:30)

4. **Regional Situation Awareness (1:15 - 1:45):**
   - Switch persona to **"Coordinator"** in the top right.
   - Click **"Operations Dashboard"**.
   - Point out the metrics:
     - **Hope Haven (Zone A):** 310 evacuees, needs **120 food packets**, only has **20 on hand** (Shortage: **100 packets**).
     - **Riverside Hub (Zone B):** Holds 200 packets, with **50 available surplus**.
   - Point to the **Storage Health Indicator** showing persistent storage telemetry.

5. **Running Intelligent Resource Matching (1:45 - 2:30):**
   - Click the **"Resource Matching & Approvals"** tab.
   - Highlight the notice banner: **"HUMAN COORDINATOR APPROVAL MANDATORY"** (AidMesh never lets AI autonomously dispatch physical goods).
   - Click **"Run Intelligent Resource Matcher"**.
   - Show the generated recommendation card:
     - Route: **Riverside Logistics Hub ➔ Hope Haven Emergency Shelter**.
     - Quantity: **50 packets**.
     - Calculation Breakdown: Target demanded 120, had 20. 50 surplus allocated. Leaves **50 packets shortage** remaining.
   - Click **"Propose Transfer"**.

---

## Act 3: Approval, Atomic Accounting, & Audit Ledger (2:30 - 3:30)

6. **Approving the Transfer (2:30 - 2:55):**
   - In the Active Allocations Pipeline, locate the proposed transfer.
   - Click **"Approve Transfer"**.
   - Point out the status change to **"APPROVED"** and the **"Queued (Offline)"** badge until confirmed.
   - Show that Riverside's available stock decreased by 50, and allocated stock increased by 50. Total inventory was strictly conserved.

7. **Dispatch & Receipt (2:55 - 3:15):**
   - Click **"Dispatch Shipment"**: Status transitions to **"DISPATCHED"**.
   - Click **"Mark Received & Stock In"**: Status transitions to **"RECEIVED"**.
   - Target shelter's inventory now holds **70 packets** (20 original + 50 received). Mass conservation verified.

8. **Closing Statement (3:15 - 3:30):**
   - Switch back to **"Operations Dashboard"** and point to the **Operational Audit Trail**.
   - *"AidMesh proves that AI in humanitarian missions doesn't need to be cloud-dependent or hallucinate numbers. It provides sovereign intelligence when infrastructure fails, with human authority always at the center."*
