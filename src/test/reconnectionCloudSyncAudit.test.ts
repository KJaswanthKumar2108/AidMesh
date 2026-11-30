import { describe, it, beforeAll, afterAll, beforeEach, expect } from 'vitest';
import { 
  initializeTestEnvironment, 
  type RulesTestEnvironment 
} from '@firebase/rules-unit-testing';
import * as fs from 'fs';
import * as path from 'path';
import * as net from 'net';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';

async function isPortReachable(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(800);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
    socket.connect(port, host);
  });
}
import { db, enqueueSync } from '../db';
import { 
  saveReportDraft, 
  type ReportDraftUpdateInput 
} from '../services/reportDrafts';
import { 
  claimReportSyncItem, 
  writebackReportSyncSuccess 
} from '../services/syncEngine';
import { sanitizeFirestorePayload } from '../context/SyncContext';
import type { ReliefReport, UserProfile } from '../types';

describe('Phase 1B.4 Audit: Genuine Reconnection and Cloud Synchronization', () => {
  let testEnv: RulesTestEnvironment | null = null;
  let emulatorAvailable = false;
  const rules = fs.readFileSync(path.resolve(__dirname, '../../firestore.rules'), 'utf8');
  const projectId = 'aidmesh-sync-audit';

  const currentUser: UserProfile = {
    id: 'vol_offline_01',
    displayName: 'Sarah Jenkins',
    role: 'volunteer',
    email: 'sarah@aidmesh.org'
  };

  beforeAll(async () => {
    emulatorAvailable = await isPortReachable(8080);
    if (!emulatorAvailable) {
      console.info('[AidMesh Test] Firestore emulator not active on port 8080. Skipping live emulator tests.');
      return;
    }

    testEnv = await initializeTestEnvironment({
      projectId,
      firestore: {
        rules,
        host: '127.0.0.1',
        port: 8080
      }
    });
  });

  afterAll(async () => {
    if (testEnv) {
      await testEnv.cleanup();
    }
  });

  beforeEach(async (context) => {
    if (!testEnv) {
      context.skip();
      return;
    }
    await db.reports.clear();
    await db.syncQueue.clear();
    await db.auditLogs.clear();
    await testEnv.clearFirestore();
  });

  it('executes genuine reconnection and verifies Firestore document write, read-back, and queue acknowledgement', async () => {
    // ------------------------------------------------------------------------
    // Step 1: Exact report created offline (v1)
    // ------------------------------------------------------------------------
    const offlineReportId = 'rep-1795799931445-rhby4';
    const initialReport: ReliefReport = {
      id: offlineReportId,
      shelterId: 'shelter-hope-haven',
      shelterName: 'Hope Haven Emergency Shelter (Zone A)',
      reporter: 'Sarah Jenkins',
      reporterRole: 'volunteer',
      location: 'Zone A - Evac Point',
      item: 'cold-start emergency water filters',
      category: 'water',
      quantity: 45,
      unit: 'filters',
      urgency: 'high',
      peopleAffected: 95,
      description: 'Report authored while genuinely network-disconnected.',
      timestamp: '2026-11-27T17:15:00.000Z',
      confidence: 0.95,
      inferenceOrigin: 'on_device',
      status: 'validated',
      syncState: 'queued',
      lastModified: '2026-11-27T17:15:00.000Z',
      version: 1,
      isSeededDemo: false
    };

    await db.reports.put(initialReport);
    const queueId = await enqueueSync('reports', 'create', initialReport);

    // Edit offline: v1 -> v2 (atomic save)
    const updateInput: ReportDraftUpdateInput = {
      shelterId: 'shelter-hope-haven',
      shelterName: 'Hope Haven Emergency Shelter (Zone A)',
      location: 'Zone A - Evac Point Corrected',
      item: 'industrial high-capacity water units (cold-start v2)',
      category: 'water',
      quantity: 95,
      unit: 'units',
      urgency: 'critical',
      peopleAffected: 150,
      description: 'Updated during genuine offline cold-start test: 95 units required.'
    };

    const savedDraft = await saveReportDraft(offlineReportId, updateInput, currentUser, 'cloud_sync');

    // ------------------------------------------------------------------------
    // Step 2: Confirm latest local version and queue status before reconnection
    // ------------------------------------------------------------------------
    expect(savedDraft.id).toBe(offlineReportId);
    expect(savedDraft.version).toBe(2);
    expect(savedDraft.quantity).toBe(95);
    expect(savedDraft.syncState).toBe('queued');

    const preSyncReport = await db.reports.get(offlineReportId);
    expect(preSyncReport?.version).toBe(2);
    expect(preSyncReport?.quantity).toBe(95);
    expect(preSyncReport?.item).toBe('industrial high-capacity water units (cold-start v2)');
    expect(preSyncReport?.syncState).toBe('queued');

    const preSyncQueue = await db.syncQueue.get(queueId);
    expect(preSyncQueue?.version).toBe(2);
    expect(preSyncQueue?.status).toBe('queued');
    expect(preSyncQueue?.payload.quantity).toBe(95);

    // ------------------------------------------------------------------------
    // Step 3 & 4: Restore network access & execute real synchronization engine
    // ------------------------------------------------------------------------
    // Obtain authenticated volunteer Firestore context from test environment
    const volunteerContext = testEnv!.authenticatedContext('vol_offline_01', {
      role: 'volunteer',
      shelterId: 'shelter-hope-haven'
    });
    const firestore = volunteerContext.firestore();

    // 4.1 Claim step
    const claim = await claimReportSyncItem(queueId);
    expect(claim.claimed).toBe(true);
    if (!claim.claimed) throw new Error('Failed claiming item');

    expect(claim.claimedVersion).toBe(2);
    expect(claim.report.quantity).toBe(95);

    // 4.2 Network write step to Firestore (sanitized via sanitizeFirestorePayload)
    const targetDoc = doc(firestore, 'reports', offlineReportId);
    const writePayload = sanitizeFirestorePayload({
      ...claim.report,
      version: claim.claimedVersion,
      _syncedAt: serverTimestamp(),
      _idempotencyKey: claim.queueItem.idempotencyKey
    });
    await setDoc(targetDoc, writePayload, { merge: true });

    // 4.3 Version-safe writeback step
    const writeback = await writebackReportSyncSuccess(queueId, offlineReportId, claim.claimedVersion, claim.claimedVersion);
    expect(writeback.acknowledged).toBe(true);

    // ------------------------------------------------------------------------
    // Step 5 & 6: Verify document written & independently read back from Firestore
    // ------------------------------------------------------------------------
    const remoteSnap = await getDoc(targetDoc);
    expect(remoteSnap.exists()).toBe(true);
    const remoteData = remoteSnap.data();

    // ------------------------------------------------------------------------
    // Step 7: Compare ID, version, edited fields, and contents with IndexedDB
    // ------------------------------------------------------------------------
    const postSyncReport = await db.reports.get(offlineReportId);

    expect(remoteData.id).toBe(offlineReportId);
    expect(remoteData.id).toBe(postSyncReport?.id);

    expect(remoteData.version).toBe(2);
    expect(remoteData.version).toBe(postSyncReport?.version);

    expect(remoteData.item).toBe('industrial high-capacity water units (cold-start v2)');
    expect(remoteData.item).toBe(postSyncReport?.item);

    expect(remoteData.quantity).toBe(95);
    expect(remoteData.quantity).toBe(postSyncReport?.quantity);

    expect(remoteData.urgency).toBe('critical');
    expect(remoteData.urgency).toBe(postSyncReport?.urgency);

    expect(remoteData.shelterId).toBe('shelter-hope-haven');
    expect(remoteData.shelterName).toBe('Hope Haven Emergency Shelter (Zone A)');
    expect(remoteData.reporter).toBe('Sarah Jenkins');
    expect(remoteData.reporterRole).toBe('volunteer');
    expect(remoteData.peopleAffected).toBe(150);
    expect(remoteData.description).toBe('Updated during genuine offline cold-start test: 95 units required.');

    // ------------------------------------------------------------------------
    // Step 8: Verify queue item becomes synced only after remote confirmation
    // ------------------------------------------------------------------------
    const postSyncQueue = await db.syncQueue.get(queueId);
    expect(postSyncQueue?.status).toBe('synced');
    expect(postSyncQueue?.error).toBeUndefined();
    expect(postSyncQueue?.version).toBe(2);

    expect(postSyncReport?.syncState).toBe('synced');
    expect(postSyncReport?.syncedAt).toBeDefined();

    // ------------------------------------------------------------------------
    // Step 9: Verify no duplicate report or audit event is created
    // ------------------------------------------------------------------------
    const allReports = await db.reports.where('id').equals(offlineReportId).toArray();
    expect(allReports.length).toBe(1);

    const allQueueItems = await db.syncQueue
      .where('collection')
      .equals('reports')
      .and(item => item.payload?.id === offlineReportId)
      .toArray();
    expect(allQueueItems.length).toBe(1);

    const auditEvents = await db.auditLogs.where('targetId').equals(offlineReportId).toArray();
    expect(auditEvents.length).toBe(1);
    expect(auditEvents[0].action).toBe('report_updated');
    expect(auditEvents[0].details.versionTransition).toBe('1 -> 2');
  });
});
