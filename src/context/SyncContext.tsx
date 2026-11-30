import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { db, recordAuditLog } from '../db';
import { firestore, getFirebaseConfigStatus } from '../lib/firebase';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import type { SyncQueueItem, ReliefReport, SyncPrivacyMode } from '../types';
import { getSyncPrivacyMode } from '../services/privacySettings';
import { 
  claimReportSyncItem, 
  writebackReportSyncSuccess, 
  writebackReportSyncFailure 
} from '../services/syncEngine';

export { 
  claimReportSyncItem, 
  writebackReportSyncSuccess, 
  writebackReportSyncFailure 
} from '../services/syncEngine';

/**
 * Compares remote Firestore audit event against local payload for identical content
 */
export function isAuditEventContentIdentical(remote: any, local: any): boolean {
  if (!remote || !local) return false;

  if (
    remote.id !== local.id ||
    remote.actorId !== local.actorId ||
    remote.action !== local.action ||
    remote.targetType !== local.targetType ||
    remote.targetId !== local.targetId ||
    remote.timestamp !== local.timestamp
  ) {
    return false;
  }

  // Compare details payload
  try {
    const remoteDetailsStr = JSON.stringify(remote.details || {});
    const localDetailsStr = JSON.stringify(local.details || {});
    if (remoteDetailsStr !== localDetailsStr) {
      return false;
    }
  } catch {
    // If JSON comparison fails, rely on core immutable fields
  }

  return true;
}

/**
 * Helper to check if a value is a plain JavaScript object (not an Array, Date, FieldValue, Timestamp, etc.)
 */
function isPlainObject(v: any): boolean {
  return v !== null && typeof v === 'object' && (v.constructor === Object || !v.constructor);
}

/**
 * Sanitizes a document payload before writing to Cloud Firestore by stripping any fields whose value is undefined.
 * Preserves explicit null values, arrays, FieldValues (serverTimestamp), Timestamps, and primitives.
 */
export function sanitizeFirestorePayload<T extends Record<string, any>>(payload: T): T {
  if (!payload || typeof payload !== 'object') return payload;

  const sanitized: Record<string, any> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined) {
      continue; // Strip undefined so Firestore does not reject the document write
    }
    if (Array.isArray(value)) {
      sanitized[key] = value.map(item => isPlainObject(item) ? sanitizeFirestorePayload(item) : item);
    } else if (isPlainObject(value)) {
      sanitized[key] = sanitizeFirestorePayload(value);
    } else {
      sanitized[key] = value; // Preserves explicit null, primitives, FieldValues, Dates, etc.
    }
  }
  return sanitized as T;
}

/**
 * Prepares a ReliefReport payload for secure Cloud Firestore synchronization.
 * Enforces strict privacy boundaries at the serialization layer:
 * - In 'privacy_preserving' mode (default):
 *   1. Strictly omits `rawObservation`.
 *   2. Replaces unvetted / raw-leaking `description` with a standardized safe structured summary:
 *      "[Privacy-Protected] Confirmed request: ${report.quantity} ${report.unit} of ${report.item} (Urgency: ${report.urgency})"
 *      Only explicitly reviewed, safe descriptions (isDescriptionSafeToShare === true) not identical to raw observation are permitted.
 *   3. Strips internal local-only fields (syncError, isSeededDemo, clarificationPrompt).
 * - Preserves all essential humanitarian coordination fields:
 *   id, shelterId, shelterName, location, reporter, reporterRole, reporterId, item, category,
 *   quantity, unit, urgency, peopleAffected, confidence, inferenceOrigin, inferenceLatencyMs,
 *   status, timestamp, lastModified, version, _syncedAt, _idempotencyKey.
 */
export function prepareReportFirestorePayload(
  report: ReliefReport,
  syncPrivacyMode: SyncPrivacyMode = getSyncPrivacyMode()
): Record<string, any> {
  const payload: Record<string, any> = { ...report };

  // Remove local-only Dexie state properties
  delete payload.syncError;
  delete payload.isSeededDemo;

  if (syncPrivacyMode === 'privacy_preserving') {
    // 1. Strictly omit raw observation text from remote Firestore document
    delete payload.rawObservation;
    delete payload.clarificationPrompt;

    // 2. Prevent free-text leakage through description
    const isVettedSafe = report.isDescriptionSafeToShare === true;
    const matchesRaw = Boolean(
      report.rawObservation && 
      report.description && 
      (report.description.trim().toLowerCase() === report.rawObservation.trim().toLowerCase() ||
       report.rawObservation.toLowerCase().includes(report.description.trim().toLowerCase()))
    );

    if (!isVettedSafe || matchesRaw) {
      // Confirmed, validated structured summary only
      payload.description = `[Privacy-Protected] Confirmed request: ${report.quantity} ${report.unit} of ${report.item} (Urgency: ${report.urgency})`;
    }
  }

  return payload;
}

/**
 * Dedicated safe, create-first synchronization for immutable audit events
 * Attempts create first to avoid missing-document permission checks under author-scoped rules.
 * Handles lost acknowledgements, idempotent retries, race conditions, and conflict detection.
 */
export async function syncImmutableAuditEvent(
  item: SyncQueueItem,
  firestoreInstance: any
): Promise<'synced' | 'conflict'> {
  const eventId = item.payload.id;
  const targetDoc = doc(firestoreInstance, 'audit_events', eventId);

  const auditDocData = {
    id: item.payload.id,
    timestamp: item.payload.timestamp,
    actorId: item.payload.actorId,
    actorName: item.payload.actorName,
    actorRole: item.payload.actorRole,
    action: item.payload.action,
    targetType: item.payload.targetType,
    targetId: item.payload.targetId,
    details: item.payload.details || {},
    _idempotencyKey: item.idempotencyKey,
    _syncedAt: serverTimestamp()
  };

  // Step A — Attempt create (create-only, no merge)
  try {
    await setDoc(targetDoc, sanitizeFirestorePayload(auditDocData));

    // If successful: acknowledge local audit record as synchronized
    await db.auditLogs.update(eventId, {
      storageTier: 'cloud_firestore',
      remoteSynced: true,
      remoteSyncedAt: new Date().toISOString()
    });

    // Mark the queue item synced
    await db.syncQueue.update(item.id, {
      status: 'synced',
      error: undefined
    });

    return 'synced';
  } catch (createErr: any) {
    // Step B — Handle failed create
    // If write fails, do not immediately assume the event exists.
    // Attempt getDoc(targetDoc) to determine whether an existing event can be verified.
    console.info(`[AidMesh Sync] Create-first write failed for audit event ${eventId}. Verifying remote state...`, createErr?.code || createErr?.message);

    let remoteSnap: any;
    try {
      remoteSnap = await getDoc(targetDoc);
    } catch (readErr: any) {
      // Step D & E — Handle inaccessible documents or read network failures
      // If the read returns PERMISSION_DENIED:
      // - Do not expose whether the document exists.
      // - Do not mark the event synced.
      // - Preserve the local audit record and queue item.
      // - Record an appropriate synchronization failure.
      // - Do not automatically classify inaccessible documents as verified conflicts.
      // If the read fails due to network problems:
      // - Preserve the queue entry and local audit event for retry.
      const isPermissionDenied = readErr?.code === 'permission-denied' || readErr?.message?.includes('permission-denied');
      const failureMsg = isPermissionDenied
        ? `Audit event ${eventId} creation failed and remote verification was denied`
        : `Audit event ${eventId} creation failed and remote verification failed: ${readErr?.message || 'Network error'}`;

      console.warn(`[AidMesh Sync] ${failureMsg}`);
      throw new Error(failureMsg);
    }

    // Step C — Compare an accessible existing event
    // If the document exists and the authenticated user is its author (or coordinator):
    if (remoteSnap && remoteSnap.exists()) {
      const remoteData = remoteSnap.data();

      // Compare all immutable event fields
      if (isAuditEventContentIdentical(remoteData, item.payload)) {
        // Step C.1: Identical content — treat as already-synchronized (e.g. recovered lost acknowledgement or concurrent write)
        console.info(`[AidMesh Sync] Audit event ${eventId} already exists remotely with identical data. Acknowledging as synced.`);
        await db.auditLogs.update(eventId, {
          storageTier: 'cloud_firestore',
          remoteSynced: true,
          remoteSyncedAt: new Date().toISOString()
        });
        await db.syncQueue.update(item.id, {
          status: 'synced',
          error: undefined
        });
        return 'synced';
      } else {
        // Step C.2: Different content — mark conflict, never overwrite
        console.warn(`[AidMesh Sync] Conflict on audit event ${eventId}: remote data differs from intended event.`);
        await db.syncQueue.update(item.id, {
          status: 'conflict',
          error: 'Remote audit event already exists with differing content'
        });
        return 'conflict';
      }
    }

    // If the document does not exist remotely (e.g. network failure or validation error during create), rethrow createErr
    throw createErr;
  }
}


export interface SyncResult {
  success: boolean;
  syncedCount: number;
  failedCount: number;
  message: string;
}

interface SyncContextType {
  isOnline: boolean;
  isSimulatedOffline: boolean;
  effectiveOnline: boolean;
  queuedCount: number;
  failedCount: number;
  isSyncing: boolean;
  lastSyncTime: string | null;
  syncMode: 'cloud_sync' | 'local_only';
  toggleSimulatedOffline: () => void;
  triggerSync: () => Promise<SyncResult>;
  retryFailedSync: () => Promise<SyncResult>;
}

const SyncContext = createContext<SyncContextType | undefined>(undefined);

export const SyncProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [isSimulatedOffline, setIsSimulatedOffline] = useState<boolean>(false);
  const [queuedCount, setQueuedCount] = useState<number>(0);
  const [failedCount, setFailedCount] = useState<number>(0);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [lastSyncTime, setLastSyncTime] = useState<string | null>(() => {
    return localStorage.getItem('aidmesh_last_sync');
  });

  const effectiveOnline = isOnline && !isSimulatedOffline;
  const configStatus = getFirebaseConfigStatus();
  const syncMode = (configStatus.isConfigured && firestore) ? 'cloud_sync' : 'local_only';

  // Refresh counts from IndexedDB
  const refreshQueueCount = useCallback(async () => {
    try {
      const queued = await db.syncQueue
        .where('status')
        .equals('queued')
        .count();
      const failed = await db.syncQueue
        .where('status')
        .equals('failed')
        .count();

      setQueuedCount(queued);
      setFailedCount(failed);
    } catch (err) {
      console.warn('[AidMesh] Failed counting sync queue:', err);
    }
  }, []);

  // Sync execution logic
  const executeSync = useCallback(async (includeFailed: boolean): Promise<SyncResult> => {
    if (!effectiveOnline) {
      return {
        success: false,
        syncedCount: 0,
        failedCount: 0,
        message: 'Device is offline. Operations remain preserved in local queue.'
      };
    }

    if (syncMode === 'local_only' || !firestore) {
      console.info('[AidMesh Sync] Running in Local Mode: Firebase unconfigured. Operations preserved in IndexedDB.');
      return {
        success: false,
        syncedCount: 0,
        failedCount: 0,
        message: 'Local Mode: Firebase unconfigured. Records stored safely in IndexedDB without remote synchronization.'
      };
    }

    if (isSyncing) {
      return {
        success: false,
        syncedCount: 0,
        failedCount: 0,
        message: 'Synchronization already in progress.'
      };
    }

    setIsSyncing(true);
    let synced = 0;
    let failed = 0;

    try {
      let itemsToSync = await db.syncQueue
        .where('status')
        .equals('queued')
        .sortBy('timestamp');

      if (includeFailed) {
        const failedItems = await db.syncQueue
          .where('status')
          .equals('failed')
          .sortBy('timestamp');
        itemsToSync = [...itemsToSync, ...failedItems];
      }

      if (itemsToSync.length === 0) {
        setIsSyncing(false);
        return {
          success: true,
          syncedCount: 0,
          failedCount: 0,
          message: 'Sync queue is clear. No pending operations.'
        };
      }

      console.info(`[AidMesh Sync] Attempting remote sync for ${itemsToSync.length} items to Cloud Firestore...`);

      let syncedReportsCount = 0;

      for (const item of itemsToSync) {
        let currentClaimedVersion = item.version || 1;
        let currentReportId = item.payload?.id;

        try {
          // ---------------------------------------------------------
          // DEDICATED IMMUTABLE AUDIT EVENT PATH
          // Create-only, idempotent verification, no merge/update
          // ---------------------------------------------------------
          if (item.collection === 'audit_events') {
            let claimSuccess = false;
            await db.transaction('rw', [db.syncQueue], async () => {
              const currentQueueItem = await db.syncQueue.get(item.id);
              if (!currentQueueItem) return;
              const allowed = includeFailed ? ['queued', 'failed'] : ['queued'];
              if (!allowed.includes(currentQueueItem.status)) return;
              await db.syncQueue.update(item.id, { status: 'syncing' });
              claimSuccess = true;
            });

            if (!claimSuccess) continue;

            const outcome = await syncImmutableAuditEvent(item, firestore);
            if (outcome === 'synced') {
              synced++;
            } else {
              failed++;
            }
            continue;
          }

          // ---------------------------------------------------------
          // REPORTS SYNC PATH (Race-Safe Claim & Version Writeback)
          // ---------------------------------------------------------
          if (item.collection === 'reports') {
            const claimResult = await claimReportSyncItem(item.id, includeFailed);
            if (!claimResult.claimed) {
              console.info(`[AidMesh Sync] Report sync claim skipped for item ${item.id}: ${claimResult.reason}`);
              continue;
            }

            const claimedReport = claimResult.report;
            currentClaimedVersion = claimResult.claimedVersion;
            currentReportId = claimedReport.id;
            const targetDoc = doc(firestore, 'reports', claimedReport.id);

            // Pre-flight conflict check & version verification
            let finalVersion = currentClaimedVersion;
            try {
              const remoteSnap = await getDoc(targetDoc);
              if (remoteSnap.exists()) {
                const remoteData = remoteSnap.data();
                const remoteVersion = remoteData?.version || 0;
                const remoteModified = remoteData?.lastModified ? new Date(remoteData.lastModified).getTime() : 0;
                const localModified = claimedReport.lastModified ? new Date(claimedReport.lastModified).getTime() : Date.now();

                if (remoteVersion >= finalVersion) {
                  if (localModified > remoteModified) {
                    // Local timestamp is newer: local change wins, increment version
                    finalVersion = remoteVersion + 1;
                  } else if (remoteModified > localModified) {
                    // Remote timestamp is newer: conflict detected! Mark conflict and do not overwrite
                    console.warn(`[AidMesh Sync] Conflict on reports/${claimedReport.id}: remote is newer.`);
                    await db.transaction('rw', [db.reports, db.syncQueue], async () => {
                      const rep = await db.reports.get(claimedReport.id);
                      if (rep && rep.version === currentClaimedVersion) {
                        await db.reports.update(claimedReport.id, {
                          syncState: 'conflict',
                          syncError: `Remote document has newer version v${remoteVersion}`
                        });
                      }
                      await db.syncQueue.update(item.id, {
                        status: 'failed',
                        error: `Version conflict: remote v${remoteVersion} is newer`
                      });
                    });
                    failed++;
                    continue;
                  }
                }
              }
            } catch (e) {
              console.debug('[AidMesh Sync] Pre-flight conflict check bypassed:', e);
            }

            // Confirmed write to Cloud Firestore with serialization privacy guard
            const preparedReport = prepareReportFirestorePayload(
              claimedReport,
              claimedReport.syncPrivacyMode || getSyncPrivacyMode()
            );
            const writePayload = sanitizeFirestorePayload({
              ...preparedReport,
              version: finalVersion,
              _syncedAt: serverTimestamp(),
              _idempotencyKey: item.idempotencyKey
            });
            await setDoc(targetDoc, writePayload, { merge: true });

            // Version-safe writeback on success
            const writebackResult = await writebackReportSyncSuccess(
              item.id,
              claimedReport.id,
              currentClaimedVersion,
              finalVersion
            );

            if (writebackResult.acknowledged) {
              syncedReportsCount++;
              synced++;
            }
            continue;
          }

          // ---------------------------------------------------------
          // STANDARD MUTABLE COLLECTIONS PATH (inventory, etc.)
          // ---------------------------------------------------------
          let genericClaimed = false;
          await db.transaction('rw', [db.syncQueue], async () => {
            const currentQueueItem = await db.syncQueue.get(item.id);
            if (!currentQueueItem) return;
            const allowed = includeFailed ? ['queued', 'failed'] : ['queued'];
            if (!allowed.includes(currentQueueItem.status)) return;
            await db.syncQueue.update(item.id, { status: 'syncing' });
            genericClaimed = true;
          });
          if (!genericClaimed) continue;

          const targetDoc = doc(firestore, item.collection, item.payload.id);
          let finalVersion = item.version || 1;
          try {
            const remoteSnap = await getDoc(targetDoc);
            if (remoteSnap.exists()) {
              const remoteData = remoteSnap.data();
              const remoteVersion = remoteData?.version || 0;
              const remoteModified = remoteData?.lastModified ? new Date(remoteData.lastModified).getTime() : 0;
              const localModified = item.payload.lastModified ? new Date(item.payload.lastModified).getTime() : Date.now();

              if (remoteVersion >= finalVersion) {
                if (localModified > remoteModified) {
                  finalVersion = remoteVersion + 1;
                } else if (remoteModified > localModified) {
                  console.warn(`[AidMesh Sync] Conflict on ${item.collection}/${item.payload.id}: remote is newer.`);
                  await db.syncQueue.update(item.id, {
                    status: 'failed',
                    error: `Version conflict: remote v${remoteVersion} is newer`
                  });
                  failed++;
                  continue;
                }
              }
            }
          } catch (e) {
            console.debug('[AidMesh Sync] Pre-flight conflict check bypassed:', e);
          }

          // Confirmed write to Cloud Firestore
          const writePayload = sanitizeFirestorePayload({
            ...item.payload,
            version: finalVersion,
            _syncedAt: serverTimestamp(),
            _idempotencyKey: item.idempotencyKey
          });
          await setDoc(targetDoc, writePayload, { merge: true });

          // Update queue item to synced
          await db.syncQueue.update(item.id, {
            status: 'synced',
            error: undefined
          });

          // If this was an allocation, update local syncState to 'synced'
          if (item.collection === 'allocations' && item.payload?.id) {
            await db.allocations.update(item.payload.id, {
              syncState: 'synced'
            });
          }

          synced++;
        } catch (itemErr: any) {
          console.error(`[AidMesh Sync] Failed syncing ${item.collection}/${item.payload?.id}:`, itemErr);
          failed++;

          if (item.collection === 'reports' && currentReportId) {
            await writebackReportSyncFailure(
              item.id,
              currentReportId,
              currentClaimedVersion,
              itemErr.message || 'Remote synchronization failed'
            );
          } else {
            if (item.collection === 'allocations' && item.payload?.id) {
              await db.allocations.update(item.payload.id, {
                syncState: 'failed'
              });
            }
            await db.syncQueue.update(item.id, {
              status: 'failed',
              retryCount: (item.retryCount || 0) + 1,
              error: itemErr.message || 'Remote write failed'
            });
          }
        }
      }

      const now = new Date().toISOString();
      if (synced > 0) {
        setLastSyncTime(now);
        localStorage.setItem('aidmesh_last_sync', now);

        // Only log sync completion event if actual reports/domain records were synced
        // to avoid infinite recursion when syncing pure audit records
        if (syncedReportsCount > 0) {
          await recordAuditLog(
            { id: 'sync-engine', name: 'AidMesh Sync Protocol', role: 'coordinator' },
            'report_synced',
            'system',
            'queue_batch',
            { synced, failed, timestamp: now }
          );
        }
      }

      return {
        success: failed === 0,
        syncedCount: synced,
        failedCount: failed,
        message: `Synchronized ${synced} operations (${failed} failed, retryable).`
      };
    } catch (err: any) {
      console.error('[AidMesh Sync] Critical batch sync error:', err);
      return {
        success: false,
        syncedCount: synced,
        failedCount: failed,
        message: `Batch sync error: ${err.message}`
      };
    } finally {
      setIsSyncing(false);
      await refreshQueueCount();
    }
  }, [effectiveOnline, syncMode, isSyncing, refreshQueueCount]);

  const triggerSync = useCallback(() => executeSync(false), [executeSync]);
  const retryFailedSync = useCallback(() => executeSync(true), [executeSync]);

  // Network event listeners
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    refreshQueueCount();
    const interval = setInterval(refreshQueueCount, 3000);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      clearInterval(interval);
    };
  }, [refreshQueueCount]);

  // Auto-sync when effectiveOnline becomes true and items are queued
  useEffect(() => {
    if (effectiveOnline && syncMode === 'cloud_sync' && queuedCount > 0 && !isSyncing) {
      triggerSync();
    }
  }, [effectiveOnline, syncMode, queuedCount, isSyncing, triggerSync]);

  const toggleSimulatedOffline = () => {
    setIsSimulatedOffline((prev) => !prev);
  };

  return (
    <SyncContext.Provider
      value={{
        isOnline,
        isSimulatedOffline,
        effectiveOnline,
        queuedCount,
        failedCount,
        isSyncing,
        lastSyncTime,
        syncMode,
        toggleSimulatedOffline,
        triggerSync,
        retryFailedSync
      }}
    >
      {children}
    </SyncContext.Provider>
  );
};

export function useSync() {
  const context = useContext(SyncContext);
  if (!context) {
    throw new Error('useSync must be used within a SyncProvider');
  }
  return context;
}
