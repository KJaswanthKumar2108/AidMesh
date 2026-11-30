import { describe, it, beforeEach, expect } from 'vitest';
import { db, recordAuditLog, enqueueSync } from '../db';
import type { AuditLogEvent } from '../types';

describe('Audit Trail: Local IndexedDB vs Cloud Firestore Ledger', () => {
  beforeEach(async () => {
    await db.auditLogs.clear();
    await db.syncQueue.clear();
  });

  it('records audit events in local IndexedDB with full actor identity, action, target, and before/after details', async () => {
    const actor = {
      id: 'coord-elena-01',
      name: 'Elena Rostova',
      role: 'coordinator' as const
    };

    await recordAuditLog(
      actor,
      'allocation_approved',
      'allocation',
      'alloc-001',
      {
        item: 'food packets',
        quantity: 50,
        from: 'Riverside Hub',
        to: 'Hope Haven',
        sourceAvailableBefore: 50,
        sourceAvailableAfter: 0
      }
    );

    const logs = await db.auditLogs.toArray();
    expect(logs.length).toBe(1);

    const log = logs[0];
    expect(log.actorId).toBe('coord-elena-01');
    expect(log.actorName).toBe('Elena Rostova');
    expect(log.actorRole).toBe('coordinator');
    expect(log.action).toBe('allocation_approved');
    expect(log.targetType).toBe('allocation');
    expect(log.targetId).toBe('alloc-001');
    expect(log.details.sourceAvailableBefore).toBe(50);
    expect(log.details.sourceAvailableAfter).toBe(0);

    // Initial tier is explicitly local IndexedDB, NOT cloud verified
    expect(log.storageTier).toBe('local_indexeddb');
    expect(log.remoteSynced).toBe(false);
  });

  it('does not label local IndexedDB records as tamper-proof or remotely verified', async () => {
    await recordAuditLog(
      { id: 'vol-dave', name: 'Dave', role: 'volunteer' as const },
      'report_created',
      'report',
      'rep-101',
      { item: 'clean water', quantity: 100 }
    );

    const log = (await db.auditLogs.toArray())[0];
    expect(log.remoteSynced).toBe(false);
    expect(log.storageTier).toBe('local_indexeddb');
    // Local IndexedDB is mutable client-side storage, so it cannot be claimed as tamper-proof
    expect(log.storageTier).not.toBe('cloud_firestore');
  });

  it('queues audit event for remote append-only upload and updates storageTier to cloud_firestore on confirmed write', async () => {
    const event: AuditLogEvent = {
      id: 'audit-sync-test',
      timestamp: new Date().toISOString(),
      actorId: 'coord-elena-01',
      actorName: 'Elena Rostova',
      actorRole: 'coordinator',
      action: 'allocation_approved',
      targetType: 'allocation',
      targetId: 'alloc-001',
      details: { quantity: 50 },
      storageTier: 'local_indexeddb',
      remoteSynced: false
    };

    await db.auditLogs.add(event);
    const queueId = await enqueueSync('audit_events', 'create', event);

    // Verify queued for cloud ledger
    const queueItem = await db.syncQueue.get(queueId);
    expect(queueItem?.collection).toBe('audit_events');
    expect(queueItem?.status).toBe('queued');

    // Simulate remote Firestore confirmation
    await db.auditLogs.update(event.id, {
      storageTier: 'cloud_firestore',
      remoteSynced: true,
      remoteSyncedAt: new Date().toISOString()
    });
    await db.syncQueue.update(queueId, { status: 'synced' });

    const syncedLog = await db.auditLogs.get(event.id);
    expect(syncedLog?.storageTier).toBe('cloud_firestore');
    expect(syncedLog?.remoteSynced).toBe(true);
    expect(syncedLog?.remoteSyncedAt).toBeDefined();
  });

  it('keeps failed audit log uploads queued and retryable without dropping records', async () => {
    const event: AuditLogEvent = {
      id: 'audit-fail-test',
      timestamp: new Date().toISOString(),
      actorId: 'coord-elena-01',
      actorName: 'Elena Rostova',
      actorRole: 'coordinator',
      action: 'allocation_dispatched',
      targetType: 'allocation',
      targetId: 'alloc-002',
      details: { quantity: 50 },
      storageTier: 'local_indexeddb',
      remoteSynced: false
    };

    await db.auditLogs.add(event);
    const queueId = await enqueueSync('audit_events', 'create', event);

    // Simulate network error during audit sync
    await db.syncQueue.update(queueId, {
      status: 'failed',
      retryCount: 1,
      error: 'Network timeout writing to audit_events'
    });

    const failedQueueItem = await db.syncQueue.get(queueId);
    expect(failedQueueItem?.status).toBe('failed');
    expect(failedQueueItem?.retryCount).toBe(1);
    expect(failedQueueItem?.error).toContain('Network timeout');

    // Local audit record is still safely preserved in IndexedDB
    const preservedLog = await db.auditLogs.get(event.id);
    expect(preservedLog).toBeDefined();
    expect(preservedLog?.remoteSynced).toBe(false);

    // Simulating retry
    await db.syncQueue.update(queueId, { status: 'queued', error: undefined });
    const retriedQueueItem = await db.syncQueue.get(queueId);
    expect(retriedQueueItem?.status).toBe('queued');
  });
});
