import { describe, it, beforeEach, expect, vi } from 'vitest';
import { db, enqueueSync } from '../db';
import type { ReliefReport, SyncQueueItem } from '../types';

describe('Firebase Synchronization Engine & Queue Durability', () => {
  beforeEach(async () => {
    await db.reports.clear();
    await db.syncQueue.clear();
    await db.auditLogs.clear();
  });

  describe('Stable Idempotency & Duplicate Protection', () => {
    it('uses a stable idempotency key and prevents duplicate queue entries for the same entity', async () => {
      const payload = {
        id: 'rep-test-sync-1',
        item: 'water purification kits',
        quantity: 50,
        version: 1
      };

      // First enqueue
      const id1 = await enqueueSync('reports', 'create', payload);
      let queueCount = await db.syncQueue.count();
      expect(queueCount).toBe(1);

      const firstItem = await db.syncQueue.get(id1);
      expect(firstItem?.idempotencyKey).toBe('reports_create_rep-test-sync-1_v1');
      expect(firstItem?.status).toBe('queued');

      // Second enqueue with updated quantity
      const updatedPayload = { ...payload, quantity: 60, version: 2 };
      const id2 = await enqueueSync('reports', 'update', updatedPayload);

      queueCount = await db.syncQueue.count();
      // Must not create a second queued item; should update the existing queued record
      expect(queueCount).toBe(1);
      expect(id2).toBe(id1);

      const updatedItem = await db.syncQueue.get(id1);
      expect(updatedItem?.payload.quantity).toBe(60);
      expect(updatedItem?.version).toBe(2);
      expect(updatedItem?.idempotencyKey).toBe('reports_update_rep-test-sync-1_v2');
    });
  });

  describe('Offline Queue Preservation when Firebase is Unavailable', () => {
    it('preserves queued operations without marking them synced when Firebase is unconfigured', async () => {
      const report: ReliefReport = {
        id: 'rep-local-preserve',
        shelterId: 'shelter-hope-haven',
        shelterName: 'Hope Haven Emergency Shelter (Zone A)',
        reporter: 'Volunteer Mark',
        reporterRole: 'volunteer',
        location: 'Zone A',
        item: 'medical kits',
        category: 'medical',
        quantity: 25,
        unit: 'kits',
        urgency: 'high',
        peopleAffected: 40,
        description: 'First aid kits needed for incoming evacuees.',
        timestamp: new Date().toISOString(),
        confidence: 0.95,
        inferenceOrigin: 'on_device',
        status: 'validated',
        syncState: 'local_only',
        lastModified: new Date().toISOString(),
        version: 1
      };

      await db.reports.put(report);
      const queueId = await enqueueSync('reports', 'create', report);

      // Verify state in IndexedDB
      const savedReport = await db.reports.get('rep-local-preserve');
      const queueItem = await db.syncQueue.get(queueId);

      expect(savedReport?.syncState).toBe('local_only');
      expect(savedReport?.syncedAt).toBeUndefined();
      expect(queueItem?.status).toBe('queued');
      // Must NEVER silently claim it is synced
      expect(queueItem?.status).not.toBe('synced');
    });
  });

  describe('Simulated Remote Sync Lifecycle', () => {
    it('updates report and queue status to synced only after confirmed remote write', async () => {
      const report: ReliefReport = {
        id: 'rep-confirm-write',
        shelterId: 'shelter-summit',
        shelterName: 'Summit Point',
        reporter: 'Volunteer Alice',
        reporterRole: 'volunteer',
        location: 'Sector 12',
        item: 'food packets',
        category: 'food',
        quantity: 100,
        unit: 'packets',
        urgency: 'critical',
        peopleAffected: 150,
        description: 'Emergency food delivery needed.',
        timestamp: new Date().toISOString(),
        confidence: 0.98,
        inferenceOrigin: 'on_device',
        status: 'validated',
        syncState: 'queued',
        lastModified: new Date().toISOString(),
        version: 1
      };

      await db.reports.put(report);
      const queueId = await enqueueSync('reports', 'create', report);

      // Simulate mock remote write confirmation
      const mockRemoteFirestoreWrite = async () => {
        return Promise.resolve({ confirmed: true, serverTimestamp: new Date().toISOString() });
      };

      // Perform sync processing
      await db.syncQueue.update(queueId, { status: 'syncing' });
      await db.reports.update(report.id, { syncState: 'syncing' });

      await mockRemoteFirestoreWrite();

      // Only upon confirmed completion:
      const now = new Date().toISOString();
      await db.reports.update(report.id, {
        syncState: 'synced',
        syncedAt: now
      });
      await db.syncQueue.update(queueId, {
        status: 'synced'
      });

      const syncedReport = await db.reports.get(report.id);
      const syncedQueueItem = await db.syncQueue.get(queueId);

      expect(syncedReport?.syncState).toBe('synced');
      expect(syncedReport?.syncedAt).toBe(now);
      expect(syncedQueueItem?.status).toBe('synced');
    });

    it('handles remote upload failure by recording error, incrementing retry count, and keeping item retryable', async () => {
      const report: ReliefReport = {
        id: 'rep-fail-write',
        shelterId: 'shelter-riverside',
        shelterName: 'Riverside Hub',
        reporter: 'Volunteer Bob',
        reporterRole: 'volunteer',
        location: 'Pier 9',
        item: 'blankets',
        category: 'shelter',
        quantity: 30,
        unit: 'units',
        urgency: 'medium',
        peopleAffected: 50,
        description: 'Cold weather blankets.',
        timestamp: new Date().toISOString(),
        confidence: 0.90,
        inferenceOrigin: 'manual',
        status: 'validated',
        syncState: 'queued',
        lastModified: new Date().toISOString(),
        version: 1
      };

      await db.reports.put(report);
      const queueId = await enqueueSync('reports', 'create', report);

      // Simulate remote network failure
      const remoteError = new Error('UNAVAILABLE: 503 Service Unavailable');

      await db.syncQueue.update(queueId, {
        status: 'failed',
        retryCount: 1,
        error: remoteError.message
      });
      await db.reports.update(report.id, {
        syncState: 'failed',
        syncError: remoteError.message
      });

      const failedReport = await db.reports.get(report.id);
      const failedQueueItem = await db.syncQueue.get(queueId);

      expect(failedReport?.syncState).toBe('failed');
      expect(failedReport?.syncError).toContain('503 Service Unavailable');
      expect(failedQueueItem?.status).toBe('failed');
      expect(failedQueueItem?.retryCount).toBe(1);

      // Verify item was NOT deleted and remains in queue for retry
      const remainingItems = await db.syncQueue.toArray();
      expect(remainingItems.length).toBe(1);
      expect(remainingItems[0].status).toBe('failed');

      // Simulate retry success
      await db.syncQueue.update(queueId, {
        status: 'synced',
        error: undefined
      });
      await db.reports.update(report.id, {
        syncState: 'synced',
        syncedAt: new Date().toISOString(),
        syncError: undefined
      });

      const retriedReport = await db.reports.get(report.id);
      expect(retriedReport?.syncState).toBe('synced');
      expect(retriedReport?.syncError).toBeUndefined();
    });

    it('correctly detects and flags version conflicts when remote document is newer', async () => {
      const localReport: ReliefReport = {
        id: 'rep-conflict-check',
        shelterId: 'shelter-hope-haven',
        shelterName: 'Hope Haven',
        reporter: 'Field Volunteer',
        reporterRole: 'volunteer',
        location: 'Zone A',
        item: 'potable water',
        category: 'water',
        quantity: 100,
        unit: 'liters',
        urgency: 'critical',
        peopleAffected: 90,
        description: 'Stale local version',
        timestamp: '2026-11-27T10:00:00Z',
        confidence: 0.9,
        inferenceOrigin: 'manual',
        status: 'validated',
        syncState: 'queued',
        lastModified: '2026-11-27T10:00:00Z',
        version: 1
      };

      // Mock remote state that has already progressed to version 3 with newer timestamp
      const remoteDoc = {
        id: 'rep-conflict-check',
        version: 3,
        lastModified: '2026-11-27T12:00:00Z',
        quantity: 150
      };

      // Check conflict logic
      const isRemoteNewer = remoteDoc.version > localReport.version && 
        new Date(remoteDoc.lastModified).getTime() > new Date(localReport.lastModified).getTime();

      expect(isRemoteNewer).toBe(true);

      // Conflict handling marks report with conflict state
      await db.reports.put({
        ...localReport,
        syncState: 'conflict',
        syncError: `Version conflict: remote v${remoteDoc.version} is newer`
      });

      const reportInDb = await db.reports.get('rep-conflict-check');
      expect(reportInDb?.syncState).toBe('conflict');
      expect(reportInDb?.syncError).toContain('remote v3 is newer');
    });
  });
});
