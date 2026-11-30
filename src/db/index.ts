import Dexie, { type Table } from 'dexie';
import type { 
  ReliefReport, 
  InventoryItem, 
  Shelter, 
  Allocation, 
  AuditLogEvent, 
  SyncQueueItem 
} from '../types';
import { getFirebaseConfigStatus } from '../lib/firebase';

export class AidMeshDatabase extends Dexie {
  reports!: Table<ReliefReport, string>;
  inventory!: Table<InventoryItem, string>;
  shelters!: Table<Shelter, string>;
  allocations!: Table<Allocation, string>;
  auditLogs!: Table<AuditLogEvent, string>;
  syncQueue!: Table<SyncQueueItem, string>;

  constructor() {
    super('AidMeshDB');
    this.version(1).stores({
      reports: 'id, shelterId, status, syncState, urgency, item, category, timestamp, lastModified',
      inventory: 'id, shelterId, item, category, lastUpdated',
      shelters: 'id, name, status',
      allocations: 'id, sourceShelterId, targetShelterId, status, isRecommendation, createdAt, updatedAt',
      auditLogs: 'id, timestamp, actorRole, action, targetType, targetId',
      syncQueue: 'id, idempotencyKey, collection, status, timestamp, retryCount'
    });
  }
}

export const db = new AidMeshDatabase();

/**
 * Queue an operation for synchronization when connectivity and cloud backend are active
 */
export async function enqueueSync(
  collection: SyncQueueItem['collection'],
  action: SyncQueueItem['action'],
  payload: any
): Promise<string> {
  const version = payload.version || 1;
  const stableIdempotencyKey = `${collection}_${action}_${payload.id}_v${version}`;
  
  // 1. Check if an item with this exact stable idempotency key already exists
  const existingByKey = await db.syncQueue
    .where('idempotencyKey')
    .equals(stableIdempotencyKey)
    .first();

  if (existingByKey) {
    if (existingByKey.status === 'synced') {
      // Document is already confirmed synchronized remotely; preserve status
      return existingByKey.id;
    }
    // Update queued/failed item with latest payload, resetting error for clean retry
    await db.syncQueue.update(existingByKey.id, {
      payload,
      timestamp: Date.now(),
      action,
      status: 'queued',
      error: undefined,
      version,
      idempotencyKey: stableIdempotencyKey
    });
    return existingByKey.id;
  }

  // 2. Check if a queued, failed, or local_only sync item already exists for this exact document ID
  const existing = await db.syncQueue
    .where('collection')
    .equals(collection)
    .and(item => (item.status === 'queued' || item.status === 'failed' || item.status === 'local_only') && item.payload?.id === payload.id)
    .first();

  if (existing) {
    await db.syncQueue.update(existing.id, {
      payload,
      timestamp: Date.now(),
      action: existing.action || action,
      status: 'queued',
      error: undefined,
      version,
      idempotencyKey: stableIdempotencyKey
    });
    return existing.id;
  }

  const queueItem: SyncQueueItem = {
    id: `queue_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
    idempotencyKey: stableIdempotencyKey,
    action,
    collection,
    payload,
    timestamp: Date.now(),
    retryCount: 0,
    status: 'queued',
    version
  };

  await db.syncQueue.add(queueItem);
  return queueItem.id;
}

/**
 * Record an audit log event in IndexedDB and enqueue for remote cloud ledger if configured
 */
export async function recordAuditLog(
  actor: { id: string; name: string; role: any },
  action: AuditLogEvent['action'],
  targetType: AuditLogEvent['targetType'],
  targetId: string,
  details: Record<string, unknown>
): Promise<void> {
  const event: AuditLogEvent = {
    id: `audit_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    timestamp: new Date().toISOString(),
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action,
    targetType,
    targetId,
    details,
    storageTier: 'local_indexeddb',
    remoteSynced: false
  };

  await db.auditLogs.add(event);

  // If Firebase is configured, enqueue audit event for remote append-only log in Firestore
  const { isConfigured } = getFirebaseConfigStatus();
  if (isConfigured) {
    try {
      await enqueueSync('audit_events', 'create', event);
    } catch (e) {
      console.warn('[AidMesh] Failed enqueuing audit event for remote sync:', e);
    }
  }
}
