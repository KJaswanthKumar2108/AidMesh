import { describe, it, expect, beforeEach } from 'vitest';
import { db, enqueueSync } from '../db';
import type { ReliefReport } from '../types';

describe('IndexedDB Offline Persistence & Sync Queue', () => {
  beforeEach(async () => {
    await db.reports.clear();
    await db.syncQueue.clear();
  });

  it('persists field report in IndexedDB with local_only/pending state', async () => {
    const report: ReliefReport = {
      id: 'rep-test-offline-1',
      shelterId: 'shelter-hope-haven',
      shelterName: 'Hope Haven Emergency Shelter (Zone A)',
      reporter: 'Field Volunteer',
      reporterRole: 'volunteer',
      location: 'Sector 4 Gym',
      item: 'emergency blankets',
      category: 'shelter',
      quantity: 50,
      unit: 'units',
      urgency: 'high',
      peopleAffected: 60,
      description: 'Cold night approaching, need extra blankets.',
      timestamp: new Date().toISOString(),
      confidence: 0.9,
      inferenceOrigin: 'on_device',
      status: 'draft',
      syncState: 'pending',
      lastModified: new Date().toISOString(),
      version: 1
    };

    await db.reports.put(report);
    const retrieved = await db.reports.get('rep-test-offline-1');

    expect(retrieved).toBeDefined();
    expect(retrieved?.quantity).toBe(50);
    expect(retrieved?.syncState).toBe('pending');
  });

  it('enqueues sync item with idempotency key and queued status', async () => {
    const payload = { id: 'rep-test-offline-1', item: 'emergency blankets' };
    const queueId = await enqueueSync('reports', 'create', payload);

    expect(queueId).toBeDefined();

    const queueItem = await db.syncQueue.get(queueId);
    expect(queueItem).toBeDefined();
    expect(queueItem?.status).toBe('queued');
    expect(queueItem?.idempotencyKey).toContain('reports_create_rep-test-offline-1');
  });

  it('prevents queue duplication when the same report is queued multiple times offline', async () => {
    const payload1 = { id: 'rep-test-dedup-1', item: 'food packets', quantity: 120 };
    const queueId1 = await enqueueSync('reports', 'create', payload1);

    // Second call with updated quantity while still queued offline
    const payload2 = { id: 'rep-test-dedup-1', item: 'food packets', quantity: 125 };
    const queueId2 = await enqueueSync('reports', 'update', payload2);

    // Queue count must remain 1 (deduplicated by document ID)
    const totalQueued = await db.syncQueue.where('status').equals('queued').count();
    expect(totalQueued).toBe(1);
    expect(queueId2).toBe(queueId1);

    const updatedItem = await db.syncQueue.get(queueId1);
    expect(updatedItem?.payload.quantity).toBe(125);
  });

  it('preserves existing local data and handles version conflicts without losing records', async () => {
    const initialReport: ReliefReport = {
      id: 'rep-conflict-1',
      shelterId: 'shelter-hope-haven',
      shelterName: 'Hope Haven Emergency Shelter (Zone A)',
      reporter: 'Volunteer Sarah',
      reporterRole: 'volunteer',
      location: 'Sector 4 Gym',
      item: 'food packets',
      category: 'food',
      quantity: 120,
      unit: 'packets',
      urgency: 'critical',
      peopleAffected: 180,
      description: 'Initial offline note',
      timestamp: new Date().toISOString(),
      confidence: 0.95,
      inferenceOrigin: 'on_device',
      status: 'validated',
      syncState: 'pending',
      lastModified: new Date(Date.now() - 5000).toISOString(),
      version: 1
    };

    await db.reports.put(initialReport);

    // Local update while offline
    const updatedReport: ReliefReport = {
      ...initialReport,
      quantity: 130, // Updated count
      description: 'Revised offline note after head count',
      version: 2,
      lastModified: new Date().toISOString()
    };

    await db.reports.put(updatedReport);

    const retrieved = await db.reports.get('rep-conflict-1');
    expect(retrieved).toBeDefined();
    expect(retrieved?.quantity).toBe(130);
    expect(retrieved?.version).toBe(2);
    expect(retrieved?.description).toBe('Revised offline note after head count');
  });
});
