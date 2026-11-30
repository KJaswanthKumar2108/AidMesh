import { db } from '../db';
import type { ReliefReport, SyncQueueItem } from '../types';

export interface ClaimResultSuccess {
  claimed: true;
  queueItem: SyncQueueItem;
  report: ReliefReport;
  claimedVersion: number;
}

export interface ClaimResultSkipped {
  claimed: false;
  reason: string;
}

export type ClaimResult = ClaimResultSuccess | ClaimResultSkipped;

/**
 * Atomically claims a report sync queue item immediately before network processing.
 * - Re-reads the queue item and report from IndexedDB within a short Dexie transaction.
 * - Verifies that the item is still eligible ('queued' or 'failed' if includeFailed).
 * - Verifies that the report has not already reached 'synced'.
 * - Records the exact claimed version and latest payload from IndexedDB.
 * - Marks both the queue item and report as 'syncing'.
 * - If state changed between discovery and claim, skips the item.
 */
export async function claimReportSyncItem(
  queueItemId: string,
  includeFailed: boolean = false
): Promise<ClaimResult> {
  return await db.transaction('rw', [db.syncQueue, db.reports], async () => {
    // 1. Re-read the queue item from IndexedDB
    const queueItem = await db.syncQueue.get(queueItemId);
    if (!queueItem) {
      return { claimed: false, reason: 'Queue item not found in IndexedDB' };
    }

    const allowedStatuses = includeFailed ? ['queued', 'failed'] : ['queued'];
    if (!allowedStatuses.includes(queueItem.status)) {
      return { claimed: false, reason: `Queue item status is "${queueItem.status}", not eligible for claim` };
    }

    const reportId = queueItem.payload?.id;
    if (!reportId) {
      return { claimed: false, reason: 'Queue item has no payload ID' };
    }

    // 2. Re-read the corresponding report from db.reports
    const report = await db.reports.get(reportId);
    if (!report) {
      return { claimed: false, reason: `Report "${reportId}" not found in local storage` };
    }

    // 3. Verify that the report has syncState other than synced
    if (report.syncState === 'synced') {
      // Already synced, resolve queue item as synced too
      await db.syncQueue.update(queueItemId, { status: 'synced', error: undefined });
      return { claimed: false, reason: 'Report is already synced' };
    }

    // 4. Capture latest version and payload from fresh IndexedDB read
    const claimedVersion = report.version || queueItem.version || 1;
    const claimedPayload: ReliefReport = { ...report };

    // 5. Mark the queue item as syncing and the report as syncing
    await db.syncQueue.update(queueItemId, {
      status: 'syncing',
      version: claimedVersion,
      payload: claimedPayload
    });

    await db.reports.update(report.id, {
      syncState: 'syncing'
    });

    return {
      claimed: true,
      queueItem: {
        ...queueItem,
        status: 'syncing',
        version: claimedVersion,
        payload: claimedPayload
      },
      report: claimedPayload,
      claimedVersion
    };
  });
}

/**
 * Version-safe writeback handler for successful report network sync.
 * - Re-reads the report from IndexedDB in a short Dexie transaction.
 * - If currentReport.version === claimedVersion and currentReport.syncState === 'syncing':
 *     Marks report as 'synced' and marks queue item as 'synced'.
 * - If local report changed (currentReport.version > claimedVersion):
 *     DO NOT mark report as synced!
 *     Keeps report in 'syncState: queued' and updates queue item with newer payload and 'status: queued'.
 */
export async function writebackReportSyncSuccess(
  queueItemId: string,
  reportId: string,
  claimedVersion: number,
  finalVersion: number
): Promise<{ acknowledged: boolean; keptQueued: boolean }> {
  return await db.transaction('rw', [db.reports, db.syncQueue], async () => {
    const currentReport = await db.reports.get(reportId);
    const currentQueue = await db.syncQueue.get(queueItemId);

    if (
      currentReport &&
      currentReport.version === claimedVersion &&
      currentReport.syncState === 'syncing'
    ) {
      // Both version and syncState match: safe to mark synced
      await db.reports.update(reportId, {
        syncState: 'synced',
        syncedAt: new Date().toISOString(),
        version: finalVersion,
        syncError: undefined
      });

      if (currentQueue) {
        await db.syncQueue.update(queueItemId, {
          status: 'synced',
          error: undefined
        });
      }

      return { acknowledged: true, keptQueued: false };
    }

    if (currentReport && currentReport.version > claimedVersion) {
      // Local report was edited to a newer version during sync!
      // DO NOT mark as synced. Keep it queued.
      console.warn(
        `[AidMesh Sync] Version mismatch on sync success for report ${reportId}: ` +
        `claimed v${claimedVersion}, but local report advanced to v${currentReport.version}. ` +
        `Preserving queued state for newer version.`
      );

      // Keep the report in syncState: 'queued'
      await db.reports.update(reportId, {
        syncState: 'queued'
      });

      // Update the queue item to ensure it remains status: 'queued' with newer report version and payload
      if (currentQueue) {
        await db.syncQueue.update(queueItemId, {
          status: 'queued',
          version: currentReport.version,
          payload: currentReport,
          timestamp: Date.now()
        });
      }

      return { acknowledged: false, keptQueued: true };
    }

    // Fallback if currentReport exists with matching version
    if (currentReport) {
      await db.reports.update(reportId, {
        syncState: 'synced',
        syncedAt: new Date().toISOString(),
        version: finalVersion,
        syncError: undefined
      });
    }

    if (currentQueue) {
      await db.syncQueue.update(queueItemId, {
        status: 'synced',
        error: undefined
      });
    }

    return { acknowledged: true, keptQueued: false };
  });
}

/**
 * Version-safe writeback handler for failed report network sync.
 * - Re-reads the report from IndexedDB in a short Dexie transaction.
 * - If currentReport.version === claimedVersion:
 *     Updates retryCount and error in db.syncQueue, marks report as 'failed'.
 * - If local report changed (currentReport.version > claimedVersion):
 *     Do NOT overwrite the newer report or mark it failed!
 *     Ensures the queue item and report retain newer payload and 'status: queued'.
 */
export async function writebackReportSyncFailure(
  queueItemId: string,
  reportId: string,
  claimedVersion: number,
  errorMessage: string
): Promise<{ markedFailed: boolean; keptQueued: boolean }> {
  return await db.transaction('rw', [db.reports, db.syncQueue], async () => {
    const currentReport = await db.reports.get(reportId);
    const currentQueue = await db.syncQueue.get(queueItemId);

    if (currentReport && currentReport.version === claimedVersion) {
      // Versions match: safe to mark failed
      await db.reports.update(reportId, {
        syncState: 'failed',
        syncError: errorMessage || 'Remote synchronization failed'
      });

      if (currentQueue) {
        await db.syncQueue.update(queueItemId, {
          status: 'failed',
          retryCount: (currentQueue.retryCount || 0) + 1,
          error: errorMessage || 'Remote write failed'
        });
      }

      return { markedFailed: true, keptQueued: false };
    }

    if (currentReport && currentReport.version > claimedVersion) {
      // Local report has newer version! Do not overwrite with failed state.
      console.warn(
        `[AidMesh Sync] Sync failure for older v${claimedVersion} ignored because local report advanced to v${currentReport.version}. ` +
        `Preserving queued state for newer version.`
      );

      // Ensure the report remains queued
      await db.reports.update(reportId, {
        syncState: 'queued'
      });

      // Ensure the queue item retains the newer payload and status queued
      if (currentQueue) {
        await db.syncQueue.update(queueItemId, {
          status: 'queued',
          version: currentReport.version,
          payload: currentReport
        });
      }

      return { markedFailed: false, keptQueued: true };
    }

    // Fallback if currentReport doesn't exist
    if (currentQueue) {
      await db.syncQueue.update(queueItemId, {
        status: 'failed',
        retryCount: (currentQueue.retryCount || 0) + 1,
        error: errorMessage || 'Remote write failed'
      });
    }

    return { markedFailed: true, keptQueued: false };
  });
}
