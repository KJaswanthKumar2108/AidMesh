import { describe, it, beforeEach, expect, vi } from 'vitest';
import { db, enqueueSync } from '../db';
import { 
  saveReportDraft, 
  isReportEligibleForEdit, 
  type ReportDraftUpdateInput 
} from '../services/reportDrafts';
import { 
  claimReportSyncItem, 
  writebackReportSyncSuccess, 
  writebackReportSyncFailure 
} from '../services/syncEngine';
import type { ReliefReport, UserProfile } from '../types';

describe('Phase 1B.3.1: Atomic Draft Saves & Race-Safe Synchronization', () => {
  const currentUser: UserProfile = {
    id: 'vol_user_1',
    displayName: 'Volunteer Sarah',
    role: 'volunteer',
    email: 'sarah@aidmesh.org'
  };

  const initialReport: ReliefReport = {
    id: 'rep-atomic-001',
    shelterId: 'shelter-hope-haven',
    shelterName: 'Hope Haven Emergency Shelter (Zone A)',
    reporter: 'Volunteer Sarah',
    reporterRole: 'volunteer',
    location: 'Sector 4 Community Center',
    item: 'water purification kits',
    category: 'water',
    quantity: 50,
    unit: 'kits',
    urgency: 'high',
    peopleAffected: 120,
    description: 'Initial observation: municipal water supply cut off.',
    rawObservation: 'Water supply cut off at Sector 4.',
    timestamp: '2026-11-27T10:00:00.000Z',
    confidence: 0.94,
    inferenceOrigin: 'on_device',
    inferenceLatencyMs: 42,
    status: 'validated',
    syncState: 'queued',
    lastModified: '2026-11-27T10:00:00.000Z',
    version: 1,
    isSeededDemo: false
  };

  const standardUpdate: ReportDraftUpdateInput = {
    shelterId: 'shelter-hope-haven',
    shelterName: 'Hope Haven Emergency Shelter (Zone A)',
    location: 'Sector 4 Community Center',
    item: 'high-capacity water purification units',
    category: 'water',
    quantity: 85,
    unit: 'units',
    urgency: 'critical',
    peopleAffected: 200,
    description: 'Updated field report: 200 evacuees require 85 purification units.',
    rawObservation: 'Updated field note'
  };

  beforeEach(async () => {
    await db.reports.clear();
    await db.syncQueue.clear();
    await db.auditLogs.clear();
    vi.restoreAllMocks();
  });

  // --------------------------------------------------------------------------
  // TEST 1: Report write failure rolls back queue and audit logs
  // --------------------------------------------------------------------------
  it('1. rolls back transaction when db.reports.put fails, leaving queue and audit untouched', async () => {
    await db.reports.put(initialReport);
    const queueId = await enqueueSync('reports', 'create', initialReport);

    // Spy on db.reports.put to simulate disk/quota storage failure
    const putSpy = vi.spyOn(db.reports, 'put').mockRejectedValueOnce(new Error('Simulated db.reports.put disk failure'));

    await expect(
      saveReportDraft(initialReport.id, standardUpdate, currentUser)
    ).rejects.toThrow('Simulated db.reports.put disk failure');

    putSpy.mockRestore();

    // Verify reports table untouched (still v1, original quantity 50)
    const reportAfter = await db.reports.get(initialReport.id);
    expect(reportAfter?.quantity).toBe(50);
    expect(reportAfter?.item).toBe('water purification kits');
    expect(reportAfter?.version).toBe(1);

    // Verify syncQueue untouched (still v1, payload quantity 50)
    const queueAfter = await db.syncQueue.get(queueId);
    expect(queueAfter?.version).toBe(1);
    expect(queueAfter?.payload.quantity).toBe(50);

    // Verify auditLogs untouched (0 audit entries)
    const auditCount = await db.auditLogs.count();
    expect(auditCount).toBe(0);
  });

  // --------------------------------------------------------------------------
  // TEST 2: Queue write failure rolls back report and audit logs
  // --------------------------------------------------------------------------
  it('2. rolls back transaction when db.syncQueue.put fails, leaving report and audit untouched', async () => {
    await db.reports.put(initialReport);
    const queueId = await enqueueSync('reports', 'create', initialReport);

    // Spy on db.syncQueue.put to simulate queue write failure
    const queueSpy = vi.spyOn(db.syncQueue, 'put').mockRejectedValueOnce(new Error('Simulated db.syncQueue.put failure'));

    await expect(
      saveReportDraft(initialReport.id, standardUpdate, currentUser)
    ).rejects.toThrow('Simulated db.syncQueue.put failure');

    queueSpy.mockRestore();

    // Dexie transaction MUST have rolled back db.reports write!
    const reportAfter = await db.reports.get(initialReport.id);
    expect(reportAfter?.quantity).toBe(50);
    expect(reportAfter?.item).toBe('water purification kits');
    expect(reportAfter?.version).toBe(1);

    // Verify syncQueue untouched
    const queueAfter = await db.syncQueue.get(queueId);
    expect(queueAfter?.version).toBe(1);
    expect(queueAfter?.payload.quantity).toBe(50);

    // Verify auditLogs untouched
    const auditCount = await db.auditLogs.count();
    expect(auditCount).toBe(0);
  });

  // --------------------------------------------------------------------------
  // TEST 3: Audit write failure rolls back report and queue
  // --------------------------------------------------------------------------
  it('3. rolls back transaction when db.auditLogs.add fails, leaving report and queue untouched', async () => {
    await db.reports.put(initialReport);
    const queueId = await enqueueSync('reports', 'create', initialReport);

    // Spy on db.auditLogs.add to simulate audit log write failure
    const auditSpy = vi.spyOn(db.auditLogs, 'add').mockRejectedValueOnce(new Error('Simulated db.auditLogs.add failure'));

    await expect(
      saveReportDraft(initialReport.id, standardUpdate, currentUser)
    ).rejects.toThrow('Simulated db.auditLogs.add failure');

    auditSpy.mockRestore();

    // Dexie transaction MUST have rolled back db.reports and db.syncQueue writes!
    const reportAfter = await db.reports.get(initialReport.id);
    expect(reportAfter?.quantity).toBe(50);
    expect(reportAfter?.item).toBe('water purification kits');
    expect(reportAfter?.version).toBe(1);

    const queueAfter = await db.syncQueue.get(queueId);
    expect(queueAfter?.version).toBe(1);
    expect(queueAfter?.payload.quantity).toBe(50);

    const auditCount = await db.auditLogs.count();
    expect(auditCount).toBe(0);
  });

  // --------------------------------------------------------------------------
  // TEST 4: Save attempted while syncState === 'syncing'
  // --------------------------------------------------------------------------
  it('4. rejects save attempt when syncState is syncing with a clear error without overwriting report', async () => {
    const inFlightReport: ReliefReport = {
      ...initialReport,
      syncState: 'syncing'
    };
    await db.reports.put(inFlightReport);
    await enqueueSync('reports', 'create', inFlightReport);

    await expect(
      saveReportDraft(inFlightReport.id, standardUpdate, currentUser)
    ).rejects.toThrow('currently synchronizing with the cloud');

    // Report remains in syncing state with original data
    const stored = await db.reports.get(inFlightReport.id);
    expect(stored?.syncState).toBe('syncing');
    expect(stored?.quantity).toBe(50);
    expect(stored?.version).toBe(1);
  });

  // --------------------------------------------------------------------------
  // TEST 5: Save attempted while syncState === 'synced'
  // --------------------------------------------------------------------------
  it('5. rejects save attempt when syncState is synced, leaving report untouched', async () => {
    const syncedReport: ReliefReport = {
      ...initialReport,
      syncState: 'synced',
      syncedAt: '2026-11-27T10:15:00.000Z'
    };
    await db.reports.put(syncedReport);

    await expect(
      saveReportDraft(syncedReport.id, standardUpdate, currentUser)
    ).rejects.toThrow('already been synchronized with Cloud Firestore');

    const stored = await db.reports.get(syncedReport.id);
    expect(stored?.syncState).toBe('synced');
    expect(stored?.quantity).toBe(50);
    expect(stored?.version).toBe(1);
  });

  // --------------------------------------------------------------------------
  // TEST 6: Queued report edited before sync claim
  // --------------------------------------------------------------------------
  it('6. ensures sync claim picks up the latest version and payload when edited before claim', async () => {
    await db.reports.put(initialReport);
    const queueId = await enqueueSync('reports', 'create', initialReport);

    // Edit occurs while report is still queued (before sync begins)
    const updated = await saveReportDraft(initialReport.id, standardUpdate, currentUser);
    expect(updated.version).toBe(2);
    expect(updated.quantity).toBe(85);

    // Sync engine starts and claims item
    const claim = await claimReportSyncItem(queueId);
    expect(claim.claimed).toBe(true);

    if (claim.claimed) {
      expect(claim.claimedVersion).toBe(2);
      expect(claim.report.version).toBe(2);
      expect(claim.report.quantity).toBe(85);
      expect(claim.report.item).toBe('high-capacity water purification units');
    }

    // Verify both report and queue are atomically marked syncing
    const repInDb = await db.reports.get(initialReport.id);
    const qInDb = await db.syncQueue.get(queueId);
    expect(repInDb?.syncState).toBe('syncing');
    expect(qInDb?.status).toBe('syncing');
    expect(qInDb?.version).toBe(2);
  });

  // --------------------------------------------------------------------------
  // TEST 7: Report claimed for sync cannot be edited
  // --------------------------------------------------------------------------
  it('7. prevents local draft editing while report is claimed for sync', async () => {
    await db.reports.put(initialReport);
    const queueId = await enqueueSync('reports', 'create', initialReport);

    // Claim item for sync
    const claim = await claimReportSyncItem(queueId);
    expect(claim.claimed).toBe(true);

    // While in-flight, volunteer attempts to save edit
    await expect(
      saveReportDraft(initialReport.id, standardUpdate, currentUser)
    ).rejects.toThrow('currently synchronizing with the cloud');

    // Report preserved in syncing state
    const report = await db.reports.get(initialReport.id);
    expect(report?.syncState).toBe('syncing');
    expect(report?.version).toBe(1);
    expect(report?.quantity).toBe(50);
  });

  // --------------------------------------------------------------------------
  // TEST 8: Stale in-memory candidate re-reads latest version on claim
  // --------------------------------------------------------------------------
  it('8. re-reads latest IndexedDB version during claim even if queue processor held stale candidate', async () => {
    await db.reports.put(initialReport);
    const queueId = await enqueueSync('reports', 'create', initialReport);

    // Processor discovers candidate in-memory with v1
    const staleCandidate = await db.syncQueue.get(queueId);
    expect(staleCandidate?.version).toBe(1);

    // Concurrently, an edit increments report to v2 in IndexedDB
    await saveReportDraft(initialReport.id, standardUpdate, currentUser);

    // Processor now reaches the claim step for staleCandidate.id
    const claim = await claimReportSyncItem(staleCandidate!.id);
    expect(claim.claimed).toBe(true);

    if (claim.claimed) {
      // Must NOT use stale v1: must claim fresh v2 from IndexedDB
      expect(claim.claimedVersion).toBe(2);
      expect(claim.report.version).toBe(2);
      expect(claim.report.quantity).toBe(85);
    }
  });

  // --------------------------------------------------------------------------
  // TEST 9: Old sync completion cannot mark newer local version as synced
  // --------------------------------------------------------------------------
  it('9. prevents old sync completion from marking newer local version as synced', async () => {
    await db.reports.put(initialReport);
    const queueId = await enqueueSync('reports', 'create', initialReport);

    // Sync claims v1
    const claim = await claimReportSyncItem(queueId);
    expect(claim.claimed).toBe(true);
    expect(claim.claimedVersion).toBe(1);

    // Concurrently, report advances to v2 (simulated local mutation or edit)
    const v2Report: ReliefReport = {
      ...initialReport,
      quantity: 95,
      version: 2,
      syncState: 'queued',
      lastModified: new Date().toISOString()
    };
    await db.reports.put(v2Report);
    await db.syncQueue.update(queueId, {
      status: 'queued',
      version: 2,
      payload: v2Report
    });

    // Old network sync for v1 completes now!
    const writeback = await writebackReportSyncSuccess(queueId, initialReport.id, 1, 1);

    // Writeback MUST detect version mismatch (v2 > claimed v1)
    expect(writeback.acknowledged).toBe(false);
    expect(writeback.keptQueued).toBe(true);

    // Report MUST remain queued at version 2, NEVER marked synced
    const repAfter = await db.reports.get(initialReport.id);
    expect(repAfter?.syncState).toBe('queued');
    expect(repAfter?.version).toBe(2);
    expect(repAfter?.quantity).toBe(95);

    // Queue item MUST remain queued with v2 payload
    const qAfter = await db.syncQueue.get(queueId);
    expect(qAfter?.status).toBe('queued');
    expect(qAfter?.version).toBe(2);
    expect(qAfter?.payload.quantity).toBe(95);
  });

  // --------------------------------------------------------------------------
  // TEST 10: Old failure response cannot overwrite newer queue state
  // --------------------------------------------------------------------------
  it('10. prevents old sync failure from marking newer local version as failed', async () => {
    await db.reports.put(initialReport);
    const queueId = await enqueueSync('reports', 'create', initialReport);

    // Claim v1
    const claim = await claimReportSyncItem(queueId);
    expect(claim.claimed).toBe(true);

    // Concurrently, report advances to v2
    const v2Report: ReliefReport = {
      ...initialReport,
      quantity: 110,
      version: 2,
      syncState: 'queued',
      lastModified: new Date().toISOString()
    };
    await db.reports.put(v2Report);
    await db.syncQueue.update(queueId, {
      status: 'queued',
      version: 2,
      payload: v2Report
    });

    // Old network sync for v1 fails
    const writeback = await writebackReportSyncFailure(
      queueId, 
      initialReport.id, 
      1, 
      'Network connection timeout (TCP RST)'
    );

    expect(writeback.markedFailed).toBe(false);
    expect(writeback.keptQueued).toBe(true);

    // Report remains queued at v2, NOT marked failed
    const repAfter = await db.reports.get(initialReport.id);
    expect(repAfter?.syncState).toBe('queued');
    expect(repAfter?.version).toBe(2);
    expect(repAfter?.quantity).toBe(110);

    // Queue item remains queued at v2, NOT failed
    const qAfter = await db.syncQueue.get(queueId);
    expect(qAfter?.status).toBe('queued');
    expect(qAfter?.version).toBe(2);
  });

  // --------------------------------------------------------------------------
  // TEST 11: Repeated edits followed by reconnection
  // --------------------------------------------------------------------------
  it('11. preserves exact versioning across multiple offline edits and syncs only the latest version upon reconnection', async () => {
    // Initial offline creation at v1
    await db.reports.put(initialReport);
    const queueId = await enqueueSync('reports', 'create', initialReport);

    // Edit 1: v1 -> v2 (quantity 70)
    const update1: ReportDraftUpdateInput = {
      ...standardUpdate,
      quantity: 70,
      item: 'water filtration pack v2'
    };
    const v2 = await saveReportDraft(initialReport.id, update1, currentUser);
    expect(v2.version).toBe(2);

    // Edit 2: v2 -> v3 (quantity 140)
    const update2: ReportDraftUpdateInput = {
      ...standardUpdate,
      quantity: 140,
      item: 'industrial water purification unit v3'
    };
    const v3 = await saveReportDraft(initialReport.id, update2, currentUser);
    expect(v3.version).toBe(3);

    // Verify queue only has 1 queue item for this report, containing v3
    const queueItems = await db.syncQueue
      .where('collection')
      .equals('reports')
      .and(item => item.payload?.id === initialReport.id)
      .toArray();

    expect(queueItems.length).toBe(1);
    expect(queueItems[0].version).toBe(3);
    expect(queueItems[0].payload.quantity).toBe(140);
    expect(queueItems[0].payload.item).toBe('industrial water purification unit v3');
    expect(queueItems[0].status).toBe('queued');

    // Reconnection occurs -> Sync engine claims item
    const claim = await claimReportSyncItem(queueItems[0].id);
    expect(claim.claimed).toBe(true);
    if (claim.claimed) {
      expect(claim.claimedVersion).toBe(3);
      expect(claim.report.quantity).toBe(140);
    }

    // Remote sync completes successfully
    const writeback = await writebackReportSyncSuccess(queueItems[0].id, initialReport.id, 3, 3);
    expect(writeback.acknowledged).toBe(true);

    // Final report is synced at v3
    const finalReport = await db.reports.get(initialReport.id);
    expect(finalReport?.syncState).toBe('synced');
    expect(finalReport?.version).toBe(3);
    expect(finalReport?.quantity).toBe(140);
    expect(finalReport?.syncedAt).toBeDefined();

    // Final queue item is synced
    const finalQueue = await db.syncQueue.get(queueItems[0].id);
    expect(finalQueue?.status).toBe('synced');

    // Audit trail documents both version transitions (1 -> 2 and 2 -> 3)
    const auditLogs = await db.auditLogs.where('action').equals('report_updated').toArray();
    expect(auditLogs.length).toBe(2);
    const transitions = auditLogs.map(l => l.details.versionTransition);
    expect(transitions).toContain('1 -> 2');
    expect(transitions).toContain('2 -> 3');
  });
});
