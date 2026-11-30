import { describe, it, beforeEach, expect, vi } from 'vitest';
import { db, enqueueSync } from '../db';
import { 
  saveReportDraft, 
  isReportEligibleForEdit, 
  type ReportDraftUpdateInput 
} from '../services/reportDrafts';
import type { ReliefReport, UserProfile } from '../types';

describe('Phase 1B.3: Local Report Draft Editor', () => {
  const currentUser: UserProfile = {
    id: 'vol_user_1',
    displayName: 'Volunteer Sarah',
    role: 'volunteer',
    email: 'sarah@aidmesh.org'
  };

  const initialReport: ReliefReport = {
    id: 'rep-draft-uuid-001',
    shelterId: 'shelter-hope-haven',
    shelterName: 'Hope Haven Emergency Shelter (Zone A)',
    reporter: 'Original Field Volunteer',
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

  beforeEach(async () => {
    await db.reports.clear();
    await db.syncQueue.clear();
    await db.auditLogs.clear();
  });

  // --------------------------------------------------------------------------
  // TEST 1: Opening an existing local report for editing
  // --------------------------------------------------------------------------
  it('1. verifies that an unsynchronized locally saved report is eligible for editing', async () => {
    await db.reports.put(initialReport);

    const stored = await db.reports.get(initialReport.id);
    expect(stored).toBeDefined();

    const eligibility = isReportEligibleForEdit(stored!);
    expect(eligibility.eligible).toBe(true);
    expect(eligibility.reason).toBeUndefined();

    // Verify fields match for loading into editor
    expect(stored?.item).toBe('water purification kits');
    expect(stored?.quantity).toBe(50);
    expect(stored?.urgency).toBe('high');
  });

  // --------------------------------------------------------------------------
  // TEST 2: Saving edited report contents
  // --------------------------------------------------------------------------
  it('2. successfully saves edited report contents to IndexedDB', async () => {
    await db.reports.put(initialReport);
    await enqueueSync('reports', 'create', initialReport);

    const updates: ReportDraftUpdateInput = {
      shelterId: 'shelter-summit',
      shelterName: 'Summit Point High School',
      location: 'Summit Sector North',
      item: 'high-capacity water purification units',
      category: 'water',
      quantity: 85,
      unit: 'units',
      urgency: 'critical',
      peopleAffected: 250,
      description: 'Corrected: 250 evacuees require 85 industrial filtration units immediately.',
      rawObservation: 'Corrected observation text'
    };

    const result = await saveReportDraft(initialReport.id, updates, currentUser);

    expect(result.item).toBe('high-capacity water purification units');
    expect(result.quantity).toBe(85);
    expect(result.urgency).toBe('critical');
    expect(result.peopleAffected).toBe(250);
    expect(result.shelterName).toBe('Summit Point High School');

    // Verify persisted in Dexie
    const persisted = await db.reports.get(initialReport.id);
    expect(persisted?.item).toBe('high-capacity water purification units');
    expect(persisted?.quantity).toBe(85);
  });

  // --------------------------------------------------------------------------
  // TEST 3: Preserving the original UUID
  // --------------------------------------------------------------------------
  it('3. strictly preserves the original report UUID without creating a duplicate record', async () => {
    await db.reports.put(initialReport);
    await enqueueSync('reports', 'create', initialReport);

    const updates: ReportDraftUpdateInput = {
      shelterId: initialReport.shelterId,
      shelterName: initialReport.shelterName,
      location: initialReport.location,
      item: 'water filtration tablets',
      category: 'water',
      quantity: 200,
      unit: 'boxes',
      urgency: 'medium',
      peopleAffected: 120,
      description: 'Updated count'
    };

    const result = await saveReportDraft(initialReport.id, updates, currentUser);

    // Exact UUID preservation
    expect(result.id).toBe(initialReport.id);

    // Verify only ONE report exists in Dexie
    const allReports = await db.reports.toArray();
    expect(allReports.length).toBe(1);
    expect(allReports[0].id).toBe(initialReport.id);
  });

  // --------------------------------------------------------------------------
  // TEST 4: Preserving author and creation timestamp
  // --------------------------------------------------------------------------
  it('4. preserves original author identity and creation timestamp even when edited by another volunteer', async () => {
    await db.reports.put(initialReport);
    await enqueueSync('reports', 'create', initialReport);

    const secondVolunteer: UserProfile = {
      id: 'vol_user_2',
      displayName: 'Volunteer Alex',
      role: 'volunteer',
      email: 'alex@aidmesh.org'
    };

    const updates: ReportDraftUpdateInput = {
      shelterId: initialReport.shelterId,
      shelterName: initialReport.shelterName,
      location: initialReport.location,
      item: 'packaged clean water',
      category: 'water',
      quantity: 100,
      unit: 'gallons',
      urgency: 'high',
      peopleAffected: 120,
      description: 'Corrected item type'
    };

    const result = await saveReportDraft(initialReport.id, updates, secondVolunteer);

    // Original author and timestamp strictly preserved
    expect(result.reporter).toBe('Original Field Volunteer');
    expect(result.reporterRole).toBe('volunteer');
    expect(result.timestamp).toBe('2026-11-27T10:00:00.000Z');
  });

  // --------------------------------------------------------------------------
  // TEST 5: Updating the modification timestamp and version
  // --------------------------------------------------------------------------
  it('5. updates lastModified timestamp and increments document version', async () => {
    await db.reports.put(initialReport);
    await enqueueSync('reports', 'create', initialReport);

    const updates: ReportDraftUpdateInput = {
      shelterId: initialReport.shelterId,
      shelterName: initialReport.shelterName,
      location: initialReport.location,
      item: 'water kits',
      category: 'water',
      quantity: 60,
      unit: 'kits',
      urgency: 'high',
      peopleAffected: 120,
      description: 'Updated count'
    };

    const beforeSave = Date.now();
    const result = await saveReportDraft(initialReport.id, updates, currentUser);
    const afterSave = Date.now();

    const lastModifiedTime = new Date(result.lastModified).getTime();
    expect(lastModifiedTime).toBeGreaterThanOrEqual(beforeSave);
    expect(lastModifiedTime).toBeLessThanOrEqual(afterSave);

    // Version incremented from 1 to 2
    expect(result.version).toBe(2);
  });

  // --------------------------------------------------------------------------
  // TEST 6: Preserving report history, provenance, and recording audit event
  // --------------------------------------------------------------------------
  it('6. preserves AI extraction provenance and records an audit log event', async () => {
    await db.reports.put(initialReport);
    await enqueueSync('reports', 'create', initialReport);

    const updates: ReportDraftUpdateInput = {
      shelterId: initialReport.shelterId,
      shelterName: initialReport.shelterName,
      location: initialReport.location,
      item: 'purification kits',
      category: 'water',
      quantity: 55,
      unit: 'kits',
      urgency: 'high',
      peopleAffected: 120,
      description: 'Updated description'
    };

    const result = await saveReportDraft(initialReport.id, updates, currentUser);

    // Provenance preserved
    expect(result.inferenceOrigin).toBe('on_device');
    expect(result.inferenceLatencyMs).toBe(42);
    expect(result.confidence).toBe(0.94);

    // Audit event recorded in db.auditLogs
    const auditLogs = await db.auditLogs.where('targetId').equals(initialReport.id).toArray();
    expect(auditLogs.length).toBeGreaterThan(0);
    const updateLog = auditLogs.find(l => l.action === 'report_updated');
    expect(updateLog).toBeDefined();
    expect(updateLog?.actorName).toBe('Volunteer Sarah');
    expect(updateLog?.details.version).toBe(2);
  });

  // --------------------------------------------------------------------------
  // TEST 7: No duplicate queue entry after repeated edits
  // --------------------------------------------------------------------------
  it('7. prevents duplicate sync queue entries after repeated sequential edits', async () => {
    await db.reports.put(initialReport);
    await enqueueSync('reports', 'create', initialReport);

    const initialQueueCount = await db.syncQueue.count();
    expect(initialQueueCount).toBe(1);

    // Edit 1
    await saveReportDraft(initialReport.id, {
      shelterId: initialReport.shelterId,
      shelterName: initialReport.shelterName,
      location: initialReport.location,
      item: 'water kits v1',
      category: 'water',
      quantity: 60,
      unit: 'kits',
      urgency: 'high',
      peopleAffected: 120,
      description: 'Edit 1'
    }, currentUser);

    // Edit 2
    await saveReportDraft(initialReport.id, {
      shelterId: initialReport.shelterId,
      shelterName: initialReport.shelterName,
      location: initialReport.location,
      item: 'water kits v2',
      category: 'water',
      quantity: 70,
      unit: 'kits',
      urgency: 'critical',
      peopleAffected: 140,
      description: 'Edit 2'
    }, currentUser);

    // Edit 3
    await saveReportDraft(initialReport.id, {
      shelterId: initialReport.shelterId,
      shelterName: initialReport.shelterName,
      location: initialReport.location,
      item: 'water kits v3 final',
      category: 'water',
      quantity: 95,
      unit: 'kits',
      urgency: 'critical',
      peopleAffected: 180,
      description: 'Edit 3 final'
    }, currentUser);

    // Must still have exactly ONE queue item for this report
    const queueItems = await db.syncQueue
      .where('collection')
      .equals('reports')
      .toArray();

    expect(queueItems.length).toBe(1);
    expect(queueItems[0].payload.id).toBe(initialReport.id);
  });

  // --------------------------------------------------------------------------
  // TEST 8: Queue payload reflects the latest saved contents
  // --------------------------------------------------------------------------
  it('8. ensures queue payload reflects the latest saved contents and version', async () => {
    await db.reports.put(initialReport);
    await enqueueSync('reports', 'create', initialReport);

    await saveReportDraft(initialReport.id, {
      shelterId: initialReport.shelterId,
      shelterName: initialReport.shelterName,
      location: initialReport.location,
      item: 'emergency blankets',
      category: 'shelter',
      quantity: 350,
      unit: 'pieces',
      urgency: 'critical',
      peopleAffected: 350,
      description: 'Corrected item to blankets'
    }, currentUser);

    const queueItem = await db.syncQueue
      .where('collection')
      .equals('reports')
      .first();

    expect(queueItem?.payload.item).toBe('emergency blankets');
    expect(queueItem?.payload.category).toBe('shelter');
    expect(queueItem?.payload.quantity).toBe(350);
    expect(queueItem?.payload.version).toBe(2);
    expect(queueItem?.status).toBe('queued');
    expect(queueItem?.idempotencyKey).toBe(`reports_create_${initialReport.id}_v2`);
  });

  // --------------------------------------------------------------------------
  // TEST 9: Editing while offline
  // --------------------------------------------------------------------------
  it('9. supports editing and saving while offline without network dependency', async () => {
    await db.reports.put(initialReport);
    await enqueueSync('reports', 'create', initialReport);

    // Simulate browser offline
    const originalOnLine = navigator.onLine;
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });

    try {
      const updates: ReportDraftUpdateInput = {
        shelterId: initialReport.shelterId,
        shelterName: initialReport.shelterName,
        location: initialReport.location,
        item: 'offline edited food rations',
        category: 'food',
        quantity: 150,
        unit: 'packs',
        urgency: 'high',
        peopleAffected: 200,
        description: 'Edited purely while disconnected in the field'
      };

      const result = await saveReportDraft(initialReport.id, updates, currentUser, 'cloud_sync');

      expect(result.item).toBe('offline edited food rations');
      expect(result.syncState).toBe('queued');

      const persisted = await db.reports.get(initialReport.id);
      expect(persisted?.item).toBe('offline edited food rations');
    } finally {
      Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true });
    }
  });

  // --------------------------------------------------------------------------
  // TEST 10: Persistence after application reload
  // --------------------------------------------------------------------------
  it('10. verifies that edited contents survive an application restart/reload', async () => {
    await db.reports.put(initialReport);
    await enqueueSync('reports', 'create', initialReport);

    await saveReportDraft(initialReport.id, {
      shelterId: initialReport.shelterId,
      shelterName: initialReport.shelterName,
      location: initialReport.location,
      item: 'persistent medicine boxes',
      category: 'medical',
      quantity: 40,
      unit: 'boxes',
      urgency: 'critical',
      peopleAffected: 80,
      description: 'Must survive reload'
    }, currentUser);

    // Simulate reload by re-reading directly from fresh database query
    const reloadedReport = await db.reports.get(initialReport.id);
    expect(reloadedReport).toBeDefined();
    expect(reloadedReport?.item).toBe('persistent medicine boxes');
    expect(reloadedReport?.category).toBe('medical');
    expect(reloadedReport?.quantity).toBe(40);
    expect(reloadedReport?.version).toBe(2);
    expect(reloadedReport?.reporter).toBe(initialReport.reporter);
    expect(reloadedReport?.timestamp).toBe(initialReport.timestamp);
  });

  // --------------------------------------------------------------------------
  // TEST 11: Canceling an edit without changing the stored report
  // --------------------------------------------------------------------------
  it('11. leaves the stored report completely untouched when edit is cancelled', async () => {
    await db.reports.put(initialReport);
    await enqueueSync('reports', 'create', initialReport);

    // Volunteer opens report, makes local form edits in UI, but clicks cancel
    // No saveReportDraft is called.
    const stored = await db.reports.get(initialReport.id);
    expect(stored?.item).toBe('water purification kits');
    expect(stored?.quantity).toBe(50);
    expect(stored?.version).toBe(1);
    expect(stored?.lastModified).toBe(initialReport.lastModified);
  });

  // --------------------------------------------------------------------------
  // TEST 12: Preventing unsupported edits to already synchronized reports
  // --------------------------------------------------------------------------
  it('12. prevents edits to already synchronized reports and provides clear explanation', async () => {
    const syncedReport: ReliefReport = {
      ...initialReport,
      id: 'rep-synced-cloud-001',
      syncState: 'synced',
      syncedAt: '2026-11-27T10:15:00.000Z'
    };

    await db.reports.put(syncedReport);

    const eligibility = isReportEligibleForEdit(syncedReport);
    expect(eligibility.eligible).toBe(false);
    expect(eligibility.reason).toContain('already been synchronized with Cloud Firestore');

    // Attempting to call saveReportDraft on a synced report rejects with error
    await expect(
      saveReportDraft(syncedReport.id, {
        shelterId: syncedReport.shelterId,
        shelterName: syncedReport.shelterName,
        location: syncedReport.location,
        item: 'tampered item',
        category: 'food',
        quantity: 999,
        unit: 'units',
        urgency: 'low',
        peopleAffected: 0,
        description: 'Unauthorized edit'
      }, currentUser)
    ).rejects.toThrow('already been synchronized');

    // Stored report in Dexie remains unmodified
    const untouched = await db.reports.get(syncedReport.id);
    expect(untouched?.item).toBe('water purification kits');
    expect(untouched?.syncState).toBe('synced');
  });

  // --------------------------------------------------------------------------
  // TEST 13: Handling IndexedDB write failures without showing false success
  // --------------------------------------------------------------------------
  it('13. handles IndexedDB storage failure without corrupting state or claiming success', async () => {
    await db.reports.put(initialReport);

    // Mock db.reports.put to throw an error (e.g. QuotaExceededError)
    const putSpy = vi.spyOn(db.reports, 'put').mockRejectedValueOnce(new Error('QuotaExceededError: Storage quota reached'));

    await expect(
      saveReportDraft(initialReport.id, {
        shelterId: initialReport.shelterId,
        shelterName: initialReport.shelterName,
        location: initialReport.location,
        item: 'quota test item',
        category: 'food',
        quantity: 10,
        unit: 'units',
        urgency: 'low',
        peopleAffected: 5,
        description: 'Should fail'
      }, currentUser)
    ).rejects.toThrow('QuotaExceededError');

    putSpy.mockRestore();

    // Verify stored report remains with its original values
    const stored = await db.reports.get(initialReport.id);
    expect(stored?.item).toBe('water purification kits');
  });

  // --------------------------------------------------------------------------
  // TEST 14: Existing report synchronization remains unaffected
  // --------------------------------------------------------------------------
  it('14. ensures the edited draft synchronizes with updated version and payload', async () => {
    await db.reports.put(initialReport);
    const queueId = await enqueueSync('reports', 'create', initialReport);

    // Edit report
    const updated = await saveReportDraft(initialReport.id, {
      shelterId: initialReport.shelterId,
      shelterName: initialReport.shelterName,
      location: initialReport.location,
      item: 'final validated water kits',
      category: 'water',
      quantity: 125,
      unit: 'kits',
      urgency: 'high',
      peopleAffected: 180,
      description: 'Ready for cloud sync'
    }, currentUser);

    const queueItem = (await db.syncQueue.get(queueId))!;
    expect(queueItem.payload.item).toBe('final validated water kits');
    expect(queueItem.payload.quantity).toBe(125);
    expect(queueItem.version).toBe(2);

    // Simulate remote write acknowledgement
    await db.reports.update(updated.id, {
      syncState: 'synced',
      syncedAt: new Date().toISOString(),
      version: queueItem.version
    });
    await db.syncQueue.update(queueId, { status: 'synced' });

    const syncedReport = await db.reports.get(updated.id);
    expect(syncedReport?.syncState).toBe('synced');
    expect(syncedReport?.syncedAt).toBeDefined();
    expect(syncedReport?.item).toBe('final validated water kits');
  });
});
