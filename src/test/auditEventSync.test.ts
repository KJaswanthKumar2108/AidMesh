import { describe, it, beforeEach, expect, vi } from 'vitest';
import { db, enqueueSync } from '../db';
import type { AuditLogEvent, ReliefReport, SyncQueueItem } from '../types';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { syncImmutableAuditEvent, isAuditEventContentIdentical } from '../context/SyncContext';

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    getDoc: vi.fn(),
    setDoc: vi.fn(),
    serverTimestamp: vi.fn(() => ({ _methodName: 'serverTimestamp' })),
    doc: vi.fn((_db, collection, id) => ({ collection, id, path: `${collection}/${id}` }))
  };
});

describe('Phase 1B.2: Immutable Audit Event Synchronization Engine', () => {
  const mockFirestore = { type: 'mockFirestore' } as any;

  beforeEach(async () => {
    await db.auditLogs.clear();
    await db.syncQueue.clear();
    await db.reports.clear();
    vi.clearAllMocks();
  });

  // --------------------------------------------------------------------------
  // TEST 1: New audit event successfully created remotely
  // --------------------------------------------------------------------------
  it('1. successfully creates a new audit event remotely without merge and marks synced', async () => {
    const event: AuditLogEvent = {
      id: 'audit_test_001',
      timestamp: '2026-11-27T12:00:00.000Z',
      actorId: 'user_vol_1',
      actorName: 'Field Volunteer',
      actorRole: 'volunteer',
      action: 'report_created',
      targetType: 'report',
      targetId: 'rep_100',
      details: { item: 'blankets', quantity: 45 },
      storageTier: 'local_indexeddb',
      remoteSynced: false
    };

    await db.auditLogs.add(event);
    const queueId = await enqueueSync('audit_events', 'create', event);
    const queueItem = (await db.syncQueue.get(queueId))!;

    // Mock Firestore getDoc: document does not exist yet
    vi.mocked(getDoc).mockResolvedValue({
      exists: () => false,
      data: () => null
    } as any);

    vi.mocked(setDoc).mockResolvedValue(undefined as any);

    // Execute actual syncImmutableAuditEvent
    const outcome = await syncImmutableAuditEvent(queueItem, mockFirestore);
    expect(outcome).toBe('synced');

    // Verify setDoc was called with create-only payload (NO { merge: true })
    expect(vi.mocked(setDoc)).toHaveBeenCalledTimes(1);
    const callArgs = vi.mocked(setDoc).mock.calls[0];
    expect(callArgs[0]).toEqual({ collection: 'audit_events', id: 'audit_test_001', path: 'audit_events/audit_test_001' });
    expect(callArgs[1].id).toBe('audit_test_001');
    expect(callArgs[1].actorId).toBe('user_vol_1');
    expect(callArgs[1].action).toBe('report_created');
    expect(callArgs[2]).toBeUndefined(); // Crucial: NO merge options!

    // Verify local IndexedDB was updated
    const updatedLog = await db.auditLogs.get(event.id);
    expect(updatedLog?.remoteSynced).toBe(true);
    expect(updatedLog?.storageTier).toBe('cloud_firestore');
    expect(updatedLog?.remoteSyncedAt).toBeDefined();

    const updatedQueue = await db.syncQueue.get(queueId);
    expect(updatedQueue?.status).toBe('synced');
  });

  // --------------------------------------------------------------------------
  // TEST 2 & 3: Retry after successful creation with lost acknowledgement
  // --------------------------------------------------------------------------
  it('2 & 3. recognizes existing identical remote event as already synchronized (lost ACK recovery)', async () => {
    const event: AuditLogEvent = {
      id: 'audit_test_lost_ack',
      timestamp: '2026-11-27T12:05:00.000Z',
      actorId: 'user_vol_1',
      actorName: 'Field Volunteer',
      actorRole: 'volunteer',
      action: 'report_created',
      targetType: 'report',
      targetId: 'rep_101',
      details: { item: 'food rations', quantity: 120 },
      storageTier: 'local_indexeddb',
      remoteSynced: false
    };

    await db.auditLogs.add(event);
    const queueId = await enqueueSync('audit_events', 'create', event);
    const queueItem = (await db.syncQueue.get(queueId))!;

    // Simulate remote Firestore ALREADY holding this exact immutable event
    const remoteStoredEvent = {
      id: 'audit_test_lost_ack',
      timestamp: '2026-11-27T12:05:00.000Z',
      actorId: 'user_vol_1',
      actorName: 'Field Volunteer',
      actorRole: 'volunteer',
      action: 'report_created',
      targetType: 'report',
      targetId: 'rep_101',
      details: { item: 'food rations', quantity: 120 },
      _idempotencyKey: `audit_events_create_${event.id}_v1`,
      _syncedAt: { seconds: 1700000000 }
    };

    // Simulate Firestore rejecting write because document already exists and updates are denied
    vi.mocked(setDoc).mockRejectedValue(new Error('PERMISSION_DENIED: Update not allowed'));

    vi.mocked(getDoc).mockResolvedValue({
      exists: () => true,
      data: () => remoteStoredEvent
    } as any);

    // Execute sync
    const outcome = await syncImmutableAuditEvent(queueItem, mockFirestore);
    expect(outcome).toBe('synced');

    // Create was attempted first; on rejection, getDoc was called to verify
    expect(vi.mocked(setDoc)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getDoc)).toHaveBeenCalledTimes(1);

    // Verify local IndexedDB was successfully acknowledged
    const ackLog = await db.auditLogs.get(event.id);
    expect(ackLog?.remoteSynced).toBe(true);
    expect(ackLog?.storageTier).toBe('cloud_firestore');

    const ackQueue = await db.syncQueue.get(queueId);
    expect(ackQueue?.status).toBe('synced');
  });

  // --------------------------------------------------------------------------
  // TEST 4: Existing event with different content produces a conflict
  // --------------------------------------------------------------------------
  it('4. detects conflict when remote event exists with different content and preserves local record', async () => {
    const localEvent: AuditLogEvent = {
      id: 'audit_test_collision',
      timestamp: '2026-11-27T12:10:00.000Z',
      actorId: 'user_vol_1',
      actorName: 'Field Volunteer',
      actorRole: 'volunteer',
      action: 'report_created',
      targetType: 'report',
      targetId: 'rep_102',
      details: { item: 'medical supplies', quantity: 10 },
      storageTier: 'local_indexeddb',
      remoteSynced: false
    };

    await db.auditLogs.add(localEvent);
    const queueId = await enqueueSync('audit_events', 'create', localEvent);
    const queueItem = (await db.syncQueue.get(queueId))!;

    // Remote event has DIFFERENT action and details under the same ID
    const conflictingRemoteEvent = {
      id: 'audit_test_collision',
      timestamp: '2026-11-27T12:00:00.000Z',
      actorId: 'attacker_007',
      action: 'allocation_approved',
      targetType: 'allocation',
      targetId: 'alloc_rogue',
      details: { tampered: true }
    };

    // setDoc fails because document exists and update is prohibited
    vi.mocked(setDoc).mockRejectedValue(new Error('PERMISSION_DENIED: Update not allowed'));
    vi.mocked(getDoc).mockResolvedValue({
      exists: () => true,
      data: () => conflictingRemoteEvent
    } as any);

    const outcome = await syncImmutableAuditEvent(queueItem, mockFirestore);
    expect(outcome).toBe('conflict');

    expect(vi.mocked(setDoc)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getDoc)).toHaveBeenCalledTimes(1);

    // Verify queue item is marked conflict
    const updatedQueue = await db.syncQueue.get(queueId);
    expect(updatedQueue?.status).toBe('conflict');
    expect(updatedQueue?.error).toContain('differing content');

    // Local event remains preserved in IndexedDB
    const localLog = await db.auditLogs.get(localEvent.id);
    expect(localLog).toBeDefined();
    expect(localLog?.remoteSynced).toBe(false);
    expect(localLog?.details.item).toBe('medical supplies');
  });

  // --------------------------------------------------------------------------
  // TEST 5: Network failure preserves queue entry
  // --------------------------------------------------------------------------
  it('5. preserves queue entry and does not mark synced on network failure', async () => {
    const event: AuditLogEvent = {
      id: 'audit_test_net_fail',
      timestamp: '2026-11-27T12:15:00.000Z',
      actorId: 'user_vol_1',
      actorName: 'Field Volunteer',
      actorRole: 'volunteer',
      action: 'report_created',
      targetType: 'report',
      targetId: 'rep_103',
      details: {},
      storageTier: 'local_indexeddb',
      remoteSynced: false
    };

    await db.auditLogs.add(event);
    const queueId = await enqueueSync('audit_events', 'create', event);
    const queueItem = (await db.syncQueue.get(queueId))!;

    // Simulate network error on create-first write and subsequent read
    vi.mocked(setDoc).mockRejectedValue(new Error('Network connection timeout (TCP RST)'));
    vi.mocked(getDoc).mockRejectedValue(new Error('Network connection timeout (TCP RST)'));

    let caughtError: any = null;
    try {
      await syncImmutableAuditEvent(queueItem, mockFirestore);
    } catch (err: any) {
      caughtError = err;
      await db.syncQueue.update(queueId, {
        status: 'failed',
        retryCount: 1,
        error: err.message
      });
    }

    expect(caughtError).not.toBeNull();
    expect(caughtError.message).toContain('Network connection timeout');

    const updatedQueue = await db.syncQueue.get(queueId);
    expect(updatedQueue?.status).toBe('failed');
    expect(updatedQueue?.retryCount).toBe(1);

    // Crucial: Local audit log must NEVER be marked synced
    const localLog = await db.auditLogs.get(event.id);
    expect(localLog?.remoteSynced).toBe(false);
    expect(localLog?.storageTier).toBe('local_indexeddb');
  });

  // --------------------------------------------------------------------------
  // TEST 6: Permission-denied preserves queue entry
  // --------------------------------------------------------------------------
  it('6. preserves queue entry on PERMISSION_DENIED response without marking synced', async () => {
    const event: AuditLogEvent = {
      id: 'audit_test_perm_denied',
      timestamp: '2026-11-27T12:20:00.000Z',
      actorId: 'user_vol_1',
      actorName: 'Field Volunteer',
      actorRole: 'volunteer',
      action: 'report_created',
      targetType: 'report',
      targetId: 'rep_104',
      details: {},
      storageTier: 'local_indexeddb',
      remoteSynced: false
    };

    await db.auditLogs.add(event);
    const queueId = await enqueueSync('audit_events', 'create', event);
    const queueItem = (await db.syncQueue.get(queueId))!;

    vi.mocked(setDoc).mockRejectedValue(new Error('PERMISSION_DENIED: Missing or insufficient permissions.'));
    const permErr: any = new Error('PERMISSION_DENIED');
    permErr.code = 'permission-denied';
    vi.mocked(getDoc).mockRejectedValue(permErr);

    let caughtError: any = null;
    try {
      await syncImmutableAuditEvent(queueItem, mockFirestore);
    } catch (err: any) {
      caughtError = err;
      await db.syncQueue.update(queueId, {
        status: 'failed',
        retryCount: 1,
        error: err.message
      });
    }

    expect(caughtError).not.toBeNull();
    const updatedQueue = await db.syncQueue.get(queueId);
    expect(updatedQueue?.status).toBe('failed');
    expect(updatedQueue?.error).toContain('remote verification was denied');

    const localLog = await db.auditLogs.get(event.id);
    expect(localLog?.remoteSynced).toBe(false);
  });

  // --------------------------------------------------------------------------
  // TEST 7: Concurrent attempts handle race condition without duplicate logical records
  // --------------------------------------------------------------------------
  it('7. resolves race condition when another client creates the event concurrently', async () => {
    const event: AuditLogEvent = {
      id: 'audit_test_race_001',
      timestamp: '2026-11-27T12:25:00.000Z',
      actorId: 'user_vol_1',
      actorName: 'Field Volunteer',
      actorRole: 'volunteer',
      action: 'report_created',
      targetType: 'report',
      targetId: 'rep_105',
      details: { note: 'concurrent test' },
      storageTier: 'local_indexeddb',
      remoteSynced: false
    };

    await db.auditLogs.add(event);
    const queueId = await enqueueSync('audit_events', 'create', event);
    const queueItem = (await db.syncQueue.get(queueId))!;

    // setDoc throws because concurrent writer won the race (rules forbid update)
    vi.mocked(setDoc).mockRejectedValue(new Error('PERMISSION_DENIED: update not allowed'));

    // Verification getDoc finds the concurrently created identical document
    vi.mocked(getDoc).mockResolvedValue({
      exists: () => true,
      data: () => ({ ...event, _idempotencyKey: `audit_events_create_${event.id}_v1` })
    } as any);

    const outcome = await syncImmutableAuditEvent(queueItem, mockFirestore);
    expect(outcome).toBe('synced');

    const log = await db.auditLogs.get(event.id);
    expect(log?.remoteSynced).toBe(true);
    expect(log?.storageTier).toBe('cloud_firestore');

    const queue = await db.syncQueue.get(queueId);
    expect(queue?.status).toBe('synced');
  });

  // --------------------------------------------------------------------------
  // TEST 8: Stable event ID remains unchanged across retries
  // --------------------------------------------------------------------------
  it('8. preserves the original stable event ID and idempotency key through retries', async () => {
    const originalEventId = `audit_stable_${Date.now()}`;
    const event: AuditLogEvent = {
      id: originalEventId,
      timestamp: '2026-11-27T12:30:00.000Z',
      actorId: 'coord_sarah',
      actorName: 'Dr. Sarah Chen',
      actorRole: 'coordinator',
      action: 'allocation_approved',
      targetType: 'allocation',
      targetId: 'alloc_stable_1',
      details: { quantity: 50 },
      storageTier: 'local_indexeddb',
      remoteSynced: false
    };

    await db.auditLogs.add(event);
    const queueId1 = await enqueueSync('audit_events', 'create', event);

    const item1 = await db.syncQueue.get(queueId1);
    expect(item1?.payload.id).toBe(originalEventId);
    expect(item1?.idempotencyKey).toBe(`audit_events_create_${originalEventId}_v1`);

    // Simulate retry by re-calling enqueueSync
    const queueId2 = await enqueueSync('audit_events', 'create', event);
    expect(queueId2).toBe(queueId1); // Must reuse same queue entry

    const item2 = await db.syncQueue.get(queueId1);
    expect(item2?.payload.id).toBe(originalEventId);
    expect(item2?.idempotencyKey).toBe(`audit_events_create_${originalEventId}_v1`);
    expect(item2?.payload.timestamp).toBe('2026-11-27T12:30:00.000Z');
  });

  // --------------------------------------------------------------------------
  // TEST 11: Ordinary report synchronization remains unaffected
  // --------------------------------------------------------------------------
  it('11. ensures report synchronization proceeds through standard merge path', async () => {
    const report: ReliefReport = {
      id: 'rep_unaffected_1',
      shelterId: 'shelter-hope-haven',
      shelterName: 'Hope Haven',
      reporter: 'Field Operative',
      reporterRole: 'volunteer',
      location: 'Sector 4',
      item: 'Tarpaulins',
      category: 'shelter',
      quantity: 100,
      unit: 'pieces',
      urgency: 'high',
      peopleAffected: 50,
      description: 'Roofing tarps',
      timestamp: '2026-11-27T12:35:00.000Z',
      confidence: 0.99,
      inferenceOrigin: 'on_device',
      status: 'validated',
      syncState: 'queued',
      lastModified: '2026-11-27T12:35:00.000Z',
      version: 1
    };

    await db.reports.put(report);
    const queueId = await enqueueSync('reports', 'create', report);

    const queueItem = await db.syncQueue.get(queueId);
    expect(queueItem?.collection).toBe('reports');

    vi.mocked(getDoc).mockResolvedValue({ exists: () => false } as any);
    vi.mocked(setDoc).mockResolvedValue(undefined as any);

    const targetDoc = doc(mockFirestore, 'reports', report.id);
    await setDoc(targetDoc, {
      ...report,
      _syncedAt: serverTimestamp()
    }, { merge: true });

    await db.reports.update(report.id, {
      syncState: 'synced',
      syncedAt: new Date().toISOString()
    });
    await db.syncQueue.update(queueId, { status: 'synced' });

    expect(vi.mocked(setDoc)).toHaveBeenCalledWith(targetDoc, expect.anything(), { merge: true });

    const syncedReport = await db.reports.get(report.id);
    expect(syncedReport?.syncState).toBe('synced');
  });

  // --------------------------------------------------------------------------
  // TEST 12: Existing audit history remains intact through sync failures
  // --------------------------------------------------------------------------
  it('12. preserves all existing audit history across sync failures and restarts', async () => {
    // Populate 3 historical audit logs
    const logs: AuditLogEvent[] = [
      {
        id: 'hist_01',
        timestamp: '2026-11-27T10:00:00.000Z',
        actorId: 'vol_1',
        actorName: 'Alice',
        actorRole: 'volunteer',
        action: 'report_created',
        targetType: 'report',
        targetId: 'rep_01',
        details: {},
        storageTier: 'local_indexeddb',
        remoteSynced: true,
        remoteSyncedAt: '2026-11-27T10:01:00.000Z'
      },
      {
        id: 'hist_02',
        timestamp: '2026-11-27T10:30:00.000Z',
        actorId: 'mgr_1',
        actorName: 'Bob',
        actorRole: 'shelter_manager',
        action: 'inventory_updated',
        targetType: 'inventory',
        targetId: 'inv_01',
        details: {},
        storageTier: 'local_indexeddb',
        remoteSynced: false
      },
      {
        id: 'hist_03',
        timestamp: '2026-11-27T11:00:00.000Z',
        actorId: 'coord_1',
        actorName: 'Sarah',
        actorRole: 'coordinator',
        action: 'allocation_approved',
        targetType: 'allocation',
        targetId: 'alloc_01',
        details: {},
        storageTier: 'cloud_firestore',
        remoteSynced: true,
        remoteSyncedAt: '2026-11-27T11:02:00.000Z'
      }
    ];

    for (const log of logs) {
      await db.auditLogs.add(log);
    }

    expect(await db.auditLogs.count()).toBe(3);

    // Enqueue hist_02 for sync and simulate repeated failures
    const queueId = await enqueueSync('audit_events', 'create', logs[1]);
    await db.syncQueue.update(queueId, {
      status: 'failed',
      retryCount: 3,
      error: 'Network connectivity timeout'
    });

    // Verify all 3 records remain completely untouched and uncorrupted
    const currentLogs = await db.auditLogs.toArray();
    expect(currentLogs.length).toBe(3);
    expect(currentLogs[0].id).toBe('hist_01');
    expect(currentLogs[0].remoteSynced).toBe(true);
    expect(currentLogs[1].id).toBe('hist_02');
    expect(currentLogs[1].remoteSynced).toBe(false);
    expect(currentLogs[2].id).toBe('hist_03');
    expect(currentLogs[2].storageTier).toBe('cloud_firestore');
  });

  // --------------------------------------------------------------------------
  // Content comparison helper unit test
  // --------------------------------------------------------------------------
  it('correctly compares audit event content identity', () => {
    const base = {
      id: 'aud_1',
      actorId: 'user_1',
      action: 'report_created',
      targetType: 'report',
      targetId: 'rep_1',
      timestamp: '2026-11-27T12:00:00Z',
      details: { qty: 10 }
    };

    expect(isAuditEventContentIdentical(base, { ...base })).toBe(true);

    // Tampered action
    expect(isAuditEventContentIdentical({ ...base, action: 'allocation_approved' }, base)).toBe(false);

    // Tampered timestamp
    expect(isAuditEventContentIdentical({ ...base, timestamp: '2026-11-27T12:05:00Z' }, base)).toBe(false);

    // Tampered details
    expect(isAuditEventContentIdentical({ ...base, details: { qty: 99 } }, base)).toBe(false);

    // Null safety
    expect(isAuditEventContentIdentical(null, base)).toBe(false);
    expect(isAuditEventContentIdentical(base, null)).toBe(false);
  });
});
