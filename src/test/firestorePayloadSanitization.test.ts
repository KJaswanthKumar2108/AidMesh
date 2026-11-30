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
  claimReportSyncItem, 
  writebackReportSyncSuccess, 
  writebackReportSyncFailure 
} from '../services/syncEngine';
import { sanitizeFirestorePayload } from '../context/SyncContext';
import type { ReliefReport } from '../types';

describe('Phase 1B.4.1 Task B: Firestore Payload Sanitization and Safe Synchronization', () => {
  let testEnv: RulesTestEnvironment | null = null;
  let emulatorAvailable = false;
  const rules = fs.readFileSync(path.resolve(__dirname, '../../firestore.rules'), 'utf8');
  const projectId = 'aidmesh-sanitize-test';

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

  // --------------------------------------------------------------------------
  // Case 1: Report synchronization succeeds when optional fields are omitted
  // --------------------------------------------------------------------------
  it('Case 1: report synchronization succeeds when optional fields are omitted', async () => {
    const reportId = 'rep-case1-omitted';
    const report: ReliefReport = {
      id: reportId,
      shelterId: 'shelter-alpha',
      shelterName: 'Shelter Alpha',
      reporter: 'Sarah Jenkins',
      reporterRole: 'volunteer',
      location: 'Sector 4',
      item: 'canned food rations',
      category: 'food',
      quantity: 50,
      unit: 'boxes',
      urgency: 'medium',
      peopleAffected: 80,
      description: 'Standard rations report without optional fields',
      timestamp: '2026-11-28T00:00:00.000Z',
      confidence: 0.9,
      inferenceOrigin: 'on_device',
      status: 'pending_sync',
      syncState: 'queued',
      lastModified: '2026-11-28T00:00:00.000Z',
      version: 1
      // Note: rawObservation, inferenceLatencyMs, syncError, syncedAt, isSeededDemo omitted
    };

    await db.reports.put(report);
    const queueId = await enqueueSync('reports', 'create', report);

    const volunteerCtx = testEnv!.authenticatedContext('vol_san_01', {
      role: 'volunteer',
      shelterId: 'shelter-alpha'
    });
    const firestore = volunteerCtx.firestore();

    const claim = await claimReportSyncItem(queueId);
    expect(claim.claimed).toBe(true);

    const targetDoc = doc(firestore, 'reports', reportId);
    const writePayload = sanitizeFirestorePayload({
      ...claim.report,
      version: claim.claimedVersion,
      _syncedAt: serverTimestamp(),
      _idempotencyKey: claim.queueItem.idempotencyKey
    });

    await expect(setDoc(targetDoc, writePayload, { merge: true })).resolves.not.toThrow();

    const ack = await writebackReportSyncSuccess(queueId, reportId, claim.claimedVersion, claim.claimedVersion);
    expect(ack.acknowledged).toBe(true);

    const remoteSnap = await getDoc(targetDoc);
    expect(remoteSnap.exists()).toBe(true);
    expect(remoteSnap.data()?.item).toBe('canned food rations');
    expect(remoteSnap.data()?.inferenceLatencyMs).toBeUndefined();
  });

  // --------------------------------------------------------------------------
  // Case 2: Report synchronization succeeds when optional fields are explicitly undefined
  // --------------------------------------------------------------------------
  it('Case 2: report synchronization succeeds when optional fields are explicitly set to undefined', async () => {
    const reportId = 'rep-case2-undefined';
    const reportWithUndefined: ReliefReport = {
      id: reportId,
      shelterId: 'shelter-alpha',
      shelterName: 'Shelter Alpha',
      reporter: 'Sarah Jenkins',
      reporterRole: 'volunteer',
      location: 'Sector 5',
      item: 'medical emergency packs',
      category: 'medical',
      quantity: 25,
      unit: 'packs',
      urgency: 'critical',
      peopleAffected: 45,
      description: 'Report with explicit undefined optional properties',
      timestamp: '2026-11-28T00:05:00.000Z',
      confidence: 0.95,
      inferenceOrigin: 'on_device',
      status: 'pending_sync',
      syncState: 'queued',
      lastModified: '2026-11-28T00:05:00.000Z',
      version: 1,
      rawObservation: undefined,
      inferenceLatencyMs: undefined,
      syncError: undefined,
      syncedAt: undefined,
      isSeededDemo: undefined
    };

    await db.reports.put(reportWithUndefined);
    const queueId = await enqueueSync('reports', 'create', reportWithUndefined);

    const volunteerCtx = testEnv!.authenticatedContext('vol_san_01', {
      role: 'volunteer',
      shelterId: 'shelter-alpha'
    });
    const firestore = volunteerCtx.firestore();

    const claim = await claimReportSyncItem(queueId);
    expect(claim.claimed).toBe(true);

    const targetDoc = doc(firestore, 'reports', reportId);
    const writePayload = sanitizeFirestorePayload({
      ...claim.report,
      version: claim.claimedVersion,
      _syncedAt: serverTimestamp(),
      _idempotencyKey: claim.queueItem.idempotencyKey
    });

    // Verify all undefined keys were stripped
    expect('inferenceLatencyMs' in writePayload).toBe(false);
    expect('syncError' in writePayload).toBe(false);
    expect('syncedAt' in writePayload).toBe(false);
    expect('rawObservation' in writePayload).toBe(false);

    // Write should succeed without FirebaseError (Unsupported field value: undefined)
    await expect(setDoc(targetDoc, writePayload, { merge: true })).resolves.not.toThrow();

    const ack = await writebackReportSyncSuccess(queueId, reportId, claim.claimedVersion, claim.claimedVersion);
    expect(ack.acknowledged).toBe(true);

    const remoteSnap = await getDoc(targetDoc);
    expect(remoteSnap.exists()).toBe(true);
    expect(remoteSnap.data()?.item).toBe('medical emergency packs');
  });

  // --------------------------------------------------------------------------
  // Case 3: Valid values for optional fields are strictly preserved
  // --------------------------------------------------------------------------
  it('Case 3: valid values for optional fields (numbers, strings, nested objects) are preserved', async () => {
    const reportId = 'rep-case3-preserved';
    const reportWithValues: ReliefReport & { customMetadata?: Record<string, any> } = {
      id: reportId,
      shelterId: 'shelter-alpha',
      shelterName: 'Shelter Alpha',
      reporter: 'Sarah Jenkins',
      reporterRole: 'volunteer',
      location: 'Sector 6',
      item: 'potable drinking water containers',
      category: 'water',
      quantity: 120,
      unit: 'containers',
      urgency: 'high',
      peopleAffected: 200,
      description: 'Report with populated optional fields',
      rawObservation: 'Observed water tanker arrival at south gate',
      timestamp: '2026-11-28T00:10:00.000Z',
      confidence: 0.98,
      inferenceOrigin: 'on_device',
      inferenceLatencyMs: 42,
      status: 'pending_sync',
      syncState: 'queued',
      syncError: 'Previous transient failure',
      syncedAt: '2026-11-28T00:09:00.000Z',
      lastModified: '2026-11-28T00:10:00.000Z',
      version: 1,
      isSeededDemo: false,
      customMetadata: {
        sourceTag: 'manual_verification',
        verifiedCount: 120,
        subArray: ['zone_south', 'gate_2']
      }
    };

    await db.reports.put(reportWithValues as ReliefReport);
    const queueId = await enqueueSync('reports', 'create', reportWithValues as ReliefReport);

    const volunteerCtx = testEnv!.authenticatedContext('vol_san_01', {
      role: 'volunteer',
      shelterId: 'shelter-alpha'
    });
    const firestore = volunteerCtx.firestore();

    const claim = await claimReportSyncItem(queueId);
    expect(claim.claimed).toBe(true);

    const targetDoc = doc(firestore, 'reports', reportId);
    const writePayload = sanitizeFirestorePayload({
      ...claim.report,
      version: claim.claimedVersion,
      _syncedAt: serverTimestamp(),
      _idempotencyKey: claim.queueItem.idempotencyKey
    });

    // Check payload values are intact
    expect(writePayload.rawObservation).toBe('Observed water tanker arrival at south gate');
    expect(writePayload.inferenceLatencyMs).toBe(42);
    expect(writePayload.syncError).toBe('Previous transient failure');
    expect(writePayload.isSeededDemo).toBe(false);
    expect((writePayload as any).customMetadata.sourceTag).toBe('manual_verification');
    expect((writePayload as any).customMetadata.subArray).toEqual(['zone_south', 'gate_2']);

    await setDoc(targetDoc, writePayload, { merge: true });

    const ack = await writebackReportSyncSuccess(queueId, reportId, claim.claimedVersion, claim.claimedVersion);
    expect(ack.acknowledged).toBe(true);

    const remoteSnap = await getDoc(targetDoc);
    expect(remoteSnap.exists()).toBe(true);
    const data = remoteSnap.data();
    expect(data?.rawObservation).toBe('Observed water tanker arrival at south gate');
    expect(data?.inferenceLatencyMs).toBe(42);
    expect(data?.syncError).toBe('Previous transient failure');
    expect(data?.isSeededDemo).toBe(false);
    expect(data?.customMetadata?.sourceTag).toBe('manual_verification');
    expect(data?.customMetadata?.subArray).toEqual(['zone_south', 'gate_2']);
  });

  // --------------------------------------------------------------------------
  // Case 4: Explicit null values retain their intended behavior
  // --------------------------------------------------------------------------
  it('Case 4: explicit null values retain their intended behavior in payload and remote write', async () => {
    const reportId = 'rep-case4-nulls';
    const payloadWithNulls = {
      id: reportId,
      shelterId: 'shelter-alpha',
      shelterName: 'Shelter Alpha',
      reporter: 'Sarah Jenkins',
      reporterRole: 'volunteer',
      location: 'Sector 7',
      item: 'blankets',
      category: 'shelter',
      quantity: 30,
      unit: 'pieces',
      urgency: 'low',
      peopleAffected: 30,
      description: 'Report with intentional null attributes',
      timestamp: '2026-11-28T00:15:00.000Z',
      confidence: 0.8,
      inferenceOrigin: 'manual',
      status: 'pending_sync',
      syncState: 'queued',
      lastModified: '2026-11-28T00:15:00.000Z',
      version: 1,
      rawObservation: null, // Explicit null
      syncError: null,      // Explicit null (e.g., cleared error)
      notes: null,          // Explicit null
      nestedObj: {
        fieldWithNull: null,
        fieldWithUndefined: undefined,
        fieldWithValue: 'ok'
      }
    };

    const sanitized = sanitizeFirestorePayload(payloadWithNulls);

    // Nulls must be preserved
    expect(sanitized.rawObservation).toBeNull();
    expect(sanitized.syncError).toBeNull();
    expect((sanitized as any).notes).toBeNull();
    expect(sanitized.nestedObj.fieldWithNull).toBeNull();
    expect(sanitized.nestedObj.fieldWithValue).toBe('ok');
    expect('fieldWithUndefined' in sanitized.nestedObj).toBe(false);

    const volunteerCtx = testEnv!.authenticatedContext('vol_san_01', {
      role: 'volunteer',
      shelterId: 'shelter-alpha'
    });
    const firestore = volunteerCtx.firestore();
    const targetDoc = doc(firestore, 'reports', reportId);

    await setDoc(targetDoc, sanitized, { merge: true });

    const remoteSnap = await getDoc(targetDoc);
    expect(remoteSnap.exists()).toBe(true);
    const data = remoteSnap.data();
    expect(data?.rawObservation).toBeNull();
    expect(data?.syncError).toBeNull();
    expect(data?.nestedObj?.fieldWithNull).toBeNull();
    expect(data?.nestedObj?.fieldWithValue).toBe('ok');
    expect('fieldWithUndefined' in data?.nestedObj).toBe(false);
  });

  // --------------------------------------------------------------------------
  // Case 5: Sync queue items transition to synced only after confirmed remote writes
  // --------------------------------------------------------------------------
  it('Case 5: sync queue item transitions to synced only after confirmed remote write', async () => {
    const reportId = 'rep-case5-transition';
    const report: ReliefReport = {
      id: reportId,
      shelterId: 'shelter-alpha',
      shelterName: 'Shelter Alpha',
      reporter: 'Sarah Jenkins',
      reporterRole: 'volunteer',
      location: 'Sector 8',
      item: 'hygiene kits',
      category: 'sanitation',
      quantity: 60,
      unit: 'kits',
      urgency: 'medium',
      peopleAffected: 60,
      description: 'Queue transition verification report',
      timestamp: '2026-11-28T00:20:00.000Z',
      confidence: 0.9,
      inferenceOrigin: 'on_device',
      status: 'pending_sync',
      syncState: 'queued',
      lastModified: '2026-11-28T00:20:00.000Z',
      version: 1
    };

    await db.reports.put(report);
    const queueId = await enqueueSync('reports', 'create', report);

    // Initial state: queued
    const initialQueue = await db.syncQueue.get(queueId);
    expect(initialQueue?.status).toBe('queued');

    const claim = await claimReportSyncItem(queueId);
    expect(claim.claimed).toBe(true);

    // In-flight state: syncing (not synced yet)
    const claimedQueue = await db.syncQueue.get(queueId);
    expect(claimedQueue?.status).toBe('syncing');

    const claimedReport = await db.reports.get(reportId);
    expect(claimedReport?.syncState).toBe('syncing');

    // Remote write
    const volunteerCtx = testEnv!.authenticatedContext('vol_san_01', {
      role: 'volunteer',
      shelterId: 'shelter-alpha'
    });
    const firestore = volunteerCtx.firestore();
    const targetDoc = doc(firestore, 'reports', reportId);
    const payload = sanitizeFirestorePayload({
      ...claim.report,
      version: claim.claimedVersion,
      _syncedAt: serverTimestamp(),
      _idempotencyKey: claim.queueItem.idempotencyKey
    });

    await setDoc(targetDoc, payload, { merge: true });

    // Still syncing until writeback confirmation
    const preAckQueue = await db.syncQueue.get(queueId);
    expect(preAckQueue?.status).toBe('syncing');

    // Writeback acknowledgement
    const ack = await writebackReportSyncSuccess(queueId, reportId, claim.claimedVersion, claim.claimedVersion);
    expect(ack.acknowledged).toBe(true);

    // Only NOW marked synced
    const finalQueue = await db.syncQueue.get(queueId);
    expect(finalQueue?.status).toBe('synced');

    const finalReport = await db.reports.get(reportId);
    expect(finalReport?.syncState).toBe('synced');
  });

  // --------------------------------------------------------------------------
  // Case 6: Failed writes remain retryable and do not produce false success
  // --------------------------------------------------------------------------
  it('Case 6: failed writes remain retryable and do not produce false success', async () => {
    const reportId = 'rep-case6-retryable';
    const report: ReliefReport = {
      id: reportId,
      shelterId: 'shelter-alpha',
      shelterName: 'Shelter Alpha',
      reporter: 'Sarah Jenkins',
      reporterRole: 'volunteer',
      location: 'Sector 9',
      item: 'baby formula',
      category: 'food',
      quantity: 15,
      unit: 'tins',
      urgency: 'critical',
      peopleAffected: 15,
      description: 'Failure writeback resilience test',
      timestamp: '2026-11-28T00:25:00.000Z',
      confidence: 0.95,
      inferenceOrigin: 'on_device',
      status: 'pending_sync',
      syncState: 'queued',
      lastModified: '2026-11-28T00:25:00.000Z',
      version: 1
    };

    await db.reports.put(report);
    const queueId = await enqueueSync('reports', 'create', report);

    const claim = await claimReportSyncItem(queueId);
    expect(claim.claimed).toBe(true);

    // Simulate remote network failure
    const simulatedErrorMsg = 'Network connection reset by peer during upload';

    // Call writeback failure
    const failureResult = await writebackReportSyncFailure(
      queueId,
      reportId,
      claim.claimedVersion,
      simulatedErrorMsg
    );
    expect(failureResult.markedFailed).toBe(true);

    // Verify queue item is marked 'failed' (retryable), NOT 'synced'
    const queueAfterFailure = await db.syncQueue.get(queueId);
    expect(queueAfterFailure?.status).toBe('failed');
    expect(queueAfterFailure?.error).toBe(simulatedErrorMsg);

    // Verify report reflects failure and is retryable
    const reportAfterFailure = await db.reports.get(reportId);
    expect(reportAfterFailure?.syncState).toBe('failed');
    expect(reportAfterFailure?.syncError).toBe(simulatedErrorMsg);
    expect(reportAfterFailure?.version).toBe(1); // Version intact

    // Verify that the failed item can be re-claimed with includeFailed = true
    const reclaim = await claimReportSyncItem(queueId, true);
    expect(reclaim.claimed).toBe(true);
    expect(reclaim.claimedVersion).toBe(1);

    const reclaimedQueue = await db.syncQueue.get(queueId);
    expect(reclaimedQueue?.status).toBe('syncing');
  });
});
