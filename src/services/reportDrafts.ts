import { db } from '../db';
import { notifyStorageMutation } from './storagePersistence';
import { getFirebaseConfigStatus } from '../lib/firebase';
import { isStrictPositiveQuantity, isNonNegativeQuantity } from '../lib/validation';
import type { 
  ReliefReport, 
  ItemCategory, 
  UrgencyLevel, 
  UserRole,
  AuditLogEvent,
  SyncQueueItem,
  ReportStatus,
  SyncPrivacyMode
} from '../types';

export interface ReportDraftUpdateInput {
  shelterId: string;
  shelterName: string;
  location: string;
  item: string;
  category: ItemCategory;
  quantity: number | null;
  unit: string;
  urgency: UrgencyLevel;
  peopleAffected: number | null;
  description: string;
  rawObservation?: string;
  confidence?: number;
  status?: ReportStatus;
  needsClarification?: boolean;
  missingFields?: string[];
  clarificationPrompt?: string | null;
  syncPrivacyMode?: SyncPrivacyMode;
  isDescriptionSafeToShare?: boolean;
}

export interface EligibilityResult {
  eligible: boolean;
  reason?: string;
}

/**
 * Checks if a report is eligible for in-place local draft editing.
 * Cloud-synchronized reports or in-flight synchronizing reports cannot be modified as local drafts.
 */
export function isReportEligibleForEdit(report: ReliefReport | undefined | null): EligibilityResult {
  if (!report) {
    return { eligible: false, reason: 'Report not found.' };
  }

  if (report.syncState === 'synced') {
    return {
      eligible: false,
      reason: 'This report has already been synchronized with Cloud Firestore. Cloud-synchronized records cannot be modified as local drafts to preserve data integrity and prevent remote overwrites.'
    };
  }

  if (report.syncState === 'syncing') {
    return {
      eligible: false,
      reason: 'This report is currently synchronizing with the cloud. Please wait until synchronization completes before editing.'
    };
  }

  return { eligible: true };
}

/**
 * Atomically saves edited contents to an existing locally saved, unsynchronized report draft.
 * - Executes in a single Dexie read-write transaction covering db.reports, db.syncQueue, and db.auditLogs.
 * - Re-reads the fresh report state from IndexedDB within the transaction.
 * - Strictly rejects editing if the report has transitioned to 'syncing' or 'synced'.
 * - Preserves original UUID, author identity, creation timestamp, and inference provenance.
 * - Updates modification timestamp and increments version.
 * - Updates or adds the synchronization queue item in-place preserving queue entry ID and retryCount.
 * - Records an immutable audit event documenting the version transition and edited fields.
 * - Triggers storage quota and persistence notifications only after successful transaction commit.
 */
export async function saveReportDraft(
  reportId: string,
  updates: ReportDraftUpdateInput,
  currentUser: { id: string; displayName: string; role: UserRole },
  syncMode: 'cloud_sync' | 'local_only' = 'cloud_sync'
): Promise<ReliefReport> {
  if (!reportId) {
    throw new Error('Report ID is required for editing.');
  }

  if (!updates.item?.trim()) {
    throw new Error('Valid item name is required.');
  }

  // Determine if this is an incomplete draft or a confirmed report
  const isIncompleteDraft = updates.needsClarification === true || updates.status === 'draft';

  let finalQuantity: number | null = null;
  if (updates.quantity === null) {
    if (!isIncompleteDraft) {
      throw new Error('Confirmed reports require a strictly positive finite quantity.');
    }
    finalQuantity = null;
  } else if (isStrictPositiveQuantity(updates.quantity)) {
    finalQuantity = Math.round(updates.quantity);
  } else {
    throw new Error('Valid item name and a positive quantity are required (must be a finite number > 0).');
  }

  let finalPeopleAffected: number | null = null;
  if (updates.peopleAffected === null || updates.peopleAffected === undefined) {
    finalPeopleAffected = null;
  } else if (isNonNegativeQuantity(updates.peopleAffected)) {
    finalPeopleAffected = Math.round(updates.peopleAffected);
  } else {
    finalPeopleAffected = null;
  }

  // Execute all read-write mutations in a single atomic Dexie transaction
  const updatedReport = await db.transaction('rw', [db.reports, db.syncQueue, db.auditLogs], async () => {
    // 1. Re-read the latest report from IndexedDB inside transaction
    const existing = await db.reports.get(reportId);
    if (!existing) {
      throw new Error(`Report "${reportId}" not found in local storage.`);
    }

    // 2. Validate eligibility on latest state
    const eligibility = isReportEligibleForEdit(existing);
    if (!eligibility.eligible) {
      throw new Error(eligibility.reason || 'This report is not eligible for local editing.');
    }

    // Strictly check syncState: reject 'syncing' and 'synced'
    if (existing.syncState === 'syncing') {
      throw new Error('This report is currently synchronizing with the cloud. Please wait until synchronization completes before editing.');
    }
    if (existing.syncState === 'synced') {
      throw new Error('This report has already been synchronized with Cloud Firestore. Cloud-synchronized records cannot be modified as local drafts.');
    }

    const now = new Date().toISOString();
    const prevVersion = existing.version || 1;
    const nextVersion = prevVersion + 1;

    // 3. Construct updated report preserving all core immutables
    const reportToSave: ReliefReport = {
      // PRESERVE IMMUTABLE CORE IDENTITY & PROVENANCE
      id: existing.id,                                         // Original UUID strictly preserved
      reporter: existing.reporter,                             // Original author name preserved
      reporterRole: existing.reporterRole,                     // Original author role preserved
      timestamp: existing.timestamp,                           // Original creation timestamp preserved
      inferenceOrigin: existing.inferenceOrigin,               // Original inference provenance preserved
      inferenceLatencyMs: existing.inferenceLatencyMs,         // Original latency preserved
      confidence: updates.confidence !== undefined ? updates.confidence : existing.confidence,
      isSeededDemo: existing.isSeededDemo,

      // APPLY EDITED VALUES
      shelterId: updates.shelterId,
      shelterName: updates.shelterName,
      location: updates.location?.trim() || existing.location,
      item: updates.item.trim(),
      category: updates.category,
      quantity: finalQuantity,
      unit: updates.unit.trim() || 'units',
      urgency: updates.urgency,
      peopleAffected: finalPeopleAffected,
      description: updates.description.trim(),
      rawObservation: updates.rawObservation !== undefined ? updates.rawObservation : existing.rawObservation,
      needsClarification: updates.needsClarification !== undefined ? updates.needsClarification : existing.needsClarification,
      missingFields: updates.missingFields !== undefined ? updates.missingFields : existing.missingFields,
      clarificationPrompt: updates.clarificationPrompt !== undefined ? updates.clarificationPrompt : existing.clarificationPrompt,
      syncPrivacyMode: updates.syncPrivacyMode !== undefined ? updates.syncPrivacyMode : existing.syncPrivacyMode,
      isDescriptionSafeToShare: updates.isDescriptionSafeToShare !== undefined ? updates.isDescriptionSafeToShare : existing.isDescriptionSafeToShare,

      // UPDATE MODIFICATION METADATA
      lastModified: now,
      version: nextVersion,
      status: updates.status || existing.status || (isIncompleteDraft ? 'draft' : 'validated'),
      syncState: isIncompleteDraft ? 'local_only' : (syncMode === 'local_only' ? 'local_only' : 'queued'),
      syncError: undefined,
      syncedAt: undefined
    };

    // 4. Update db.reports
    await db.reports.put(reportToSave);

    // 5. Update or enqueue sync queue in-place without creating duplicate entries
    const stableIdempotencyKey = `reports_create_${reportToSave.id}_v${nextVersion}`;

    const existingQueueItem = await db.syncQueue
      .where('collection')
      .equals('reports')
      .and(item => item.payload?.id === reportToSave.id && (item.status === 'queued' || item.status === 'failed' || item.status === 'local_only'))
      .first();

    const queueRecord: SyncQueueItem = {
      id: existingQueueItem ? existingQueueItem.id : `queue_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
      idempotencyKey: stableIdempotencyKey,
      action: existingQueueItem?.action || 'create',
      collection: 'reports',
      payload: reportToSave,
      timestamp: Date.now(),
      retryCount: existingQueueItem ? (existingQueueItem.retryCount || 0) : 0,
      status: isIncompleteDraft ? 'local_only' : (syncMode === 'local_only' ? 'local_only' : 'queued'),
      version: nextVersion,
      error: undefined
    };

    await db.syncQueue.put(queueRecord);

    // 6. Record immutable audit event in db.auditLogs documenting version transition
    const auditEvent: AuditLogEvent = {
      id: `audit_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      timestamp: now,
      actorId: currentUser.id || 'anon',
      actorName: currentUser.displayName || 'Field Volunteer',
      actorRole: currentUser.role || 'volunteer',
      action: 'report_updated',
      targetType: 'report',
      targetId: existing.id,
      details: {
        item: reportToSave.item,
        quantity: reportToSave.quantity,
        shelter: reportToSave.shelterName,
        previousVersion: prevVersion,
        version: nextVersion,
        versionTransition: `${prevVersion} -> ${nextVersion}`,
        editedFields: {
          item: reportToSave.item !== existing.item,
          quantity: reportToSave.quantity !== existing.quantity,
          shelter: reportToSave.shelterName !== existing.shelterName,
          urgency: reportToSave.urgency !== existing.urgency,
          description: reportToSave.description !== existing.description
        },
        lastModified: reportToSave.lastModified
      },
      storageTier: 'local_indexeddb',
      remoteSynced: false
    };

    await db.auditLogs.add(auditEvent);

    // If Firebase is configured, enqueue audit event for remote sync within the same transaction
    const { isConfigured } = getFirebaseConfigStatus();
    if (isConfigured) {
      const auditQueueItem: SyncQueueItem = {
        id: `queue_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
        idempotencyKey: `audit_events_create_${auditEvent.id}_v1`,
        action: 'create',
        collection: 'audit_events',
        payload: auditEvent,
        timestamp: Date.now(),
        retryCount: 0,
        status: 'queued',
        version: 1
      };
      await db.syncQueue.put(auditQueueItem);
    }

    return reportToSave;
  });

  // 7. Notify storage persistence monitoring (AFTER transaction commits)
  notifyStorageMutation();

  return updatedReport;
}
