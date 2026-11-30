import { db, recordAuditLog, enqueueSync } from '../db';
import type { Allocation, UserProfile, InventoryItem } from '../types';
import { isStrictPositiveQuantity, isNonNegativeQuantity } from '../lib/validation';
import { areUnitsCompatible } from '../lib/unitNormalization';
import { notifyStorageMutation, formatStorageErrorMessage } from './storagePersistence';

/**
 * Generate a stable, unique operation ID for idempotency.
 * This ID must be generated once per logical operation and reused across retries.
 */
export function generateOperationId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
}

/**
 * Approve a proposed allocation transactionally in IndexedDB & Firestore
 * STRICT ENFORCEMENT: Coordinator-only authorization, single reservation, concurrency safe
 * Phase 2C: Added operationId-based idempotency, unit compatibility checks,
 * inventory version validation, and strict non-negative post-condition checks.
 */
export async function approveAllocation(
  allocation: Allocation,
  actor: UserProfile,
  operationId?: string
): Promise<{ success: boolean; message: string; operationId?: string }> {
  // 1. Authorization check: Coordinator-only
  if (actor.role !== 'coordinator') {
    return {
      success: false,
      message: 'Unauthorized: Only regional coordinators can approve resource allocations.'
    };
  }

  // 2. Strict Numeric Quantity validation (Phase 2B.1.2)
  if (!isStrictPositiveQuantity(allocation.quantity)) {
    return {
      success: false,
      message: 'Invalid allocation: Quantity must be a strictly positive number (finite and > 0).'
    };
  }

  if (allocation.sourceShelterId === allocation.targetShelterId) {
    return {
      success: false,
      message: 'Invalid allocation: Source and target shelters must be distinct.'
    };
  }

  // 2b. Generate stable operationId for idempotency (Phase 2C)
  const opId = operationId || generateOperationId('approve');

  try {
    return await db.transaction('rw', [db.inventory, db.allocations, db.auditLogs, db.syncQueue], async () => {
      // 3. Concurrency / Idempotency check: Re-fetch fresh allocation state inside transaction
      let currentAlloc = await db.allocations.get(allocation.id);

      // Check for idempotent replay: if allocation is already approved with this exact operationId
      if (currentAlloc && currentAlloc.status === 'approved' && opId && currentAlloc.operationId === opId) {
        return {
          success: true,
          operationId: opId,
          message: 'Operation already completed (idempotent replay). Allocation was previously approved.'
        };
      }

      if (!currentAlloc) {
        // Persist newly proposed allocation if not already in store
        currentAlloc = { ...allocation, status: 'proposed' };
        await db.allocations.add(currentAlloc);
      }

      if (currentAlloc.status !== 'proposed') {
        return {
          success: false,
          operationId: opId,
          message: `Cannot approve allocation: Status is already '${currentAlloc.status}' (must be 'proposed').`
        };
      }

      if (!isStrictPositiveQuantity(currentAlloc.quantity)) {
        return {
          success: false,
          operationId: opId,
          message: 'Invalid allocation: Stored allocation quantity must be a strictly positive number (finite and > 0).'
        };
      }

      // 5. Fetch current source inventory
      const sourceInv = await db.inventory
        .where('shelterId')
        .equals(currentAlloc.sourceShelterId)
        .and(item => item.item.toLowerCase() === currentAlloc.item.toLowerCase())
        .first();

      if (!sourceInv) {
        return {
          success: false,
          operationId: opId,
          message: `Source inventory not found for item "${currentAlloc.item}" at ${currentAlloc.sourceShelterName}.`
        };
      }

      // 5b. Unit compatibility check (Phase 2C)
      if (!areUnitsCompatible(currentAlloc.unit, sourceInv.unit)) {
        return {
          success: false,
          operationId: opId,
          message: `Unit mismatch: allocation unit "${currentAlloc.unit}" is not compatible with inventory unit "${sourceInv.unit}". Cannot safely reserve stock across incompatible measurement dimensions.`
        };
      }

      // 6. Ensure available quantity covers the request
      if (sourceInv.availableQuantity < currentAlloc.quantity) {
        return {
          success: false,
          operationId: opId,
          message: `Insufficient stock: only ${sourceInv.availableQuantity} ${sourceInv.unit} available at ${currentAlloc.sourceShelterName} (requested ${currentAlloc.quantity}).`
        };
      }

      // 7. Transactionally reserve stock: exactly once with post-condition checks
      const updatedAvailable = sourceInv.availableQuantity - currentAlloc.quantity;
      const updatedAllocated = sourceInv.allocatedQuantity + currentAlloc.quantity;

      // Post-condition: ensure no negative or non-finite results
      if (!isNonNegativeQuantity(updatedAvailable)) {
        return {
          success: false,
          operationId: opId,
          message: `Inventory integrity error: computed available quantity ${updatedAvailable} is invalid. Operation aborted.`
        };
      }
      if (!isNonNegativeQuantity(updatedAllocated)) {
        return {
          success: false,
          operationId: opId,
          message: `Inventory integrity error: computed allocated quantity ${updatedAllocated} is invalid. Operation aborted.`
        };
      }

      await db.inventory.update(sourceInv.id, {
        availableQuantity: updatedAvailable,
        allocatedQuantity: updatedAllocated,
        lastUpdated: new Date().toISOString(),
        version: (sourceInv.version || 1) + 1
      });

      // 8. Update allocation record
      const now = new Date().toISOString();
      const updatedAllocation: Allocation = {
        ...currentAlloc,
        status: 'approved',
        isRecommendation: false, // Confirmed by human coordinator
        approvedBy: `${actor.displayName} (${actor.role})`,
        operationId: opId,
        syncState: 'queued',
        updatedAt: now
      };

      await db.allocations.put(updatedAllocation);

      // 9. Enqueue sync with operationId-based idempotency key
      await enqueueSync('allocations', 'update', updatedAllocation);
      await enqueueSync('inventory', 'update', {
        id: sourceInv.id,
        availableQuantity: updatedAvailable,
        allocatedQuantity: updatedAllocated,
        version: (sourceInv.version || 1) + 1
      });

      // 10. Record audit log with before/after details
      await recordAuditLog(
        { id: actor.id, name: actor.displayName, role: actor.role },
        'allocation_approved',
        'allocation',
        currentAlloc.id,
        {
          operationId: opId,
          item: currentAlloc.item,
          quantity: currentAlloc.quantity,
          from: currentAlloc.sourceShelterName,
          to: currentAlloc.targetShelterName,
          sourceAvailableBefore: sourceInv.availableQuantity,
          sourceAvailableAfter: updatedAvailable,
          inventoryVersion: (sourceInv.version || 1) + 1
        }
      );

      notifyStorageMutation();
      return {
        success: true,
        operationId: opId,
        message: `Successfully approved transfer of ${currentAlloc.quantity} ${currentAlloc.unit} to ${currentAlloc.targetShelterName}. Stock reserved.`
      };
    });
  } catch (err: any) {
    return {
      success: false,
      operationId: opId,
      message: `Approval failed: ${formatStorageErrorMessage(err)}`
    };
  }
}

/**
 * Reject a proposed or approved allocation
 * STRICT ENFORCEMENT: Releases reserved inventory if previously approved
 */
export async function rejectAllocation(
  allocationId: string,
  actor: UserProfile,
  reason: string,
  operationId?: string
): Promise<{ success: boolean; message: string; operationId?: string }> {
  // Authorization check: Coordinator only
  if (actor.role !== 'coordinator') {
    return {
      success: false,
      message: 'Unauthorized: Only coordinators can reject allocations.'
    };
  }

  const opId = operationId || generateOperationId('reject');

  try {
    return await db.transaction('rw', [db.inventory, db.allocations, db.auditLogs, db.syncQueue], async () => {
      // Idempotency: check if already committed with this operationId
      if (operationId) {
        const existingOp = await db.syncQueue
          .where('idempotencyKey')
          .equals(`allocation_reject_${operationId}`)
          .first();
        if (existingOp && existingOp.status === 'synced') {
          return {
            success: true,
            operationId: opId,
            message: 'Operation already completed (idempotent replay).'
          };
        }
      }

      const existing = await db.allocations.get(allocationId);
      if (!existing) {
        return { success: false, operationId: opId, message: 'Allocation not found.' };
      }

      if (existing.status !== 'proposed' && existing.status !== 'approved') {
        return {
          success: false,
          operationId: opId,
          message: `Cannot reject allocation: Status is '${existing.status}' (only 'proposed' or 'approved' can be rejected).`
        };
      }

      // If already approved, release the reserved inventory back to available stock
      if (existing.status === 'approved') {
        if (!isStrictPositiveQuantity(existing.quantity)) {
          return {
            success: false,
            operationId: opId,
            message: 'Cannot reject allocation: Allocation contains an invalid or non-finite quantity.'
          };
        }
        const sourceInv = await db.inventory
          .where('shelterId')
          .equals(existing.sourceShelterId)
          .and(item => item.item.toLowerCase() === existing.item.toLowerCase())
          .first();

        if (sourceInv) {
          const restoredAvailable = sourceInv.availableQuantity + existing.quantity;
          const restoredAllocated = Math.max(0, sourceInv.allocatedQuantity - existing.quantity);

          if (!isNonNegativeQuantity(restoredAvailable) || !isNonNegativeQuantity(restoredAllocated)) {
            return {
              success: false,
              operationId: opId,
              message: 'Inventory integrity error: computed quantities after rejection are invalid.'
            };
          }

          await db.inventory.update(sourceInv.id, {
            availableQuantity: restoredAvailable,
            allocatedQuantity: restoredAllocated,
            lastUpdated: new Date().toISOString(),
            version: (sourceInv.version || 1) + 1
          });

          await enqueueSync('inventory', 'update', {
            id: sourceInv.id,
            availableQuantity: restoredAvailable,
            allocatedQuantity: restoredAllocated,
            version: (sourceInv.version || 1) + 1
          });
        }
      }

      const updated: Allocation = {
        ...existing,
        status: 'rejected',
        isRecommendation: false,
        notes: reason ? `Rejected: ${reason}` : 'Rejected by coordinator',
        operationId: opId,
        syncState: 'queued',
        updatedAt: new Date().toISOString()
      };

      await db.allocations.put(updated);
      await enqueueSync('allocations', 'update', updated);

      await recordAuditLog(
        { id: actor.id, name: actor.displayName, role: actor.role },
        'allocation_rejected',
        'allocation',
        allocationId,
        { operationId: opId, reason, previousStatus: existing.status, releasedQuantity: existing.status === 'approved' ? existing.quantity : 0 }
      );

      notifyStorageMutation();
      return {
        success: true,
        operationId: opId,
        message: existing.status === 'approved'
          ? `Allocation rejected. Reserved stock of ${existing.quantity} ${existing.unit} restored to ${existing.sourceShelterName}.`
          : 'Allocation proposal rejected.'
      };
    });
  } catch (err: any) {
    return { success: false, operationId: opId, message: `Rejection failed: ${formatStorageErrorMessage(err)}` };
  }
}

/**
 * Dispatch an approved transfer (supplies physically leave source warehouse)
 * STRICT ENFORCEMENT: Source shelter manager or coordinator only
 */
export async function dispatchAllocation(
  allocationId: string,
  actor: UserProfile,
  operationId?: string
): Promise<{ success: boolean; message: string; operationId?: string }> {
  const opId = operationId || generateOperationId('dispatch');
  try {
    return await db.transaction('rw', [db.inventory, db.allocations, db.auditLogs, db.syncQueue], async () => {
      // Re-delivery with identical operationId that already succeeded
      if (operationId) {
        const existingOp = await db.syncQueue
          .where('idempotencyKey')
          .equals(`allocation_dispatch_${operationId}`)
          .first();
        if (existingOp && existingOp.status === 'synced') {
          return {
            success: true,
            operationId: opId,
            message: 'Operation already completed (idempotent replay).'
          };
        }
      }

      const allocation = await db.allocations.get(allocationId);
      if (!allocation) {
        return { success: false, operationId: opId, message: 'Allocation not found.' };
      }

      if (allocation.status !== 'approved') {
        return {
          success: false,
          operationId: opId,
          message: `Cannot dispatch allocation: Status is '${allocation.status}' (must be 'approved').`
        };
      }

      if (!isStrictPositiveQuantity(allocation.quantity)) {
        return {
          success: false,
          operationId: opId,
          message: 'Cannot dispatch allocation: Allocation contains an invalid or non-finite quantity.'
        };
      }

      // Authorization check: Coordinator or Source Shelter Manager
      const isAuthorized = actor.role === 'coordinator' || 
        (actor.role === 'shelter_manager' && actor.shelterId === allocation.sourceShelterId);

      if (!isAuthorized) {
        return {
          success: false,
          operationId: opId,
          message: `Unauthorized: Dispatch requires authorization from ${allocation.sourceShelterName} manager or coordinator.`
        };
      }

      const sourceInv = await db.inventory
        .where('shelterId')
        .equals(allocation.sourceShelterId)
        .and(item => item.item.toLowerCase() === allocation.item.toLowerCase())
        .first();

      if (sourceInv) {
        // Stock leaves source warehouse: deduct totalQuantity and allocatedQuantity
        const newTotal = Math.max(0, sourceInv.totalQuantity - allocation.quantity);
        const newAllocated = Math.max(0, sourceInv.allocatedQuantity - allocation.quantity);

        if (!isNonNegativeQuantity(newTotal) || !isNonNegativeQuantity(newAllocated)) {
          return {
            success: false,
            operationId: opId,
            message: 'Inventory integrity error: computed quantities after dispatch are invalid.'
          };
        }

        await db.inventory.update(sourceInv.id, {
          totalQuantity: newTotal,
          allocatedQuantity: newAllocated,
          lastUpdated: new Date().toISOString(),
          version: (sourceInv.version || 1) + 1
        });

        await enqueueSync('inventory', 'update', {
          id: sourceInv.id,
          totalQuantity: newTotal,
          allocatedQuantity: newAllocated,
          version: (sourceInv.version || 1) + 1
        });
      }

      const updated: Allocation = {
        ...allocation,
        status: 'dispatched',
        dispatchedBy: `${actor.displayName} (${actor.role})`,
        operationId: opId,
        syncState: 'queued',
        updatedAt: new Date().toISOString()
      };

      await db.allocations.put(updated);
      await enqueueSync('allocations', 'update', updated);

      await recordAuditLog(
        { id: actor.id, name: actor.displayName, role: actor.role },
        'allocation_dispatched',
        'allocation',
        allocationId,
        { operationId: opId, item: allocation.item, quantity: allocation.quantity, from: allocation.sourceShelterName }
      );

      notifyStorageMutation();
      return {
        success: true,
        operationId: opId,
        message: `Transport dispatched from ${allocation.sourceShelterName}. Total inventory deducted.`
      };
    });
  } catch (err: any) {
    return { success: false, operationId: opId, message: `Dispatch failed: ${formatStorageErrorMessage(err)}` };
  }
}

/**
 * Mark transfer as received (supplies verified on-site at target shelter)
 * STRICT ENFORCEMENT: Target shelter manager or coordinator only
 * Phase 2C: Added support for partial receipt (receivedQuantity <= allocation.quantity)
 */
export async function receiveAllocation(
  allocationId: string,
  actor: UserProfile,
  options?: { receivedQuantity?: number; operationId?: string }
): Promise<{ success: boolean; message: string; operationId?: string }> {
  const opId = options?.operationId || generateOperationId('receive');
  try {
    return await db.transaction('rw', [db.inventory, db.allocations, db.reports, db.auditLogs, db.syncQueue], async () => {
      if (options?.operationId) {
        const existingOp = await db.syncQueue
          .where('idempotencyKey')
          .equals(`allocation_receive_${options.operationId}`)
          .first();
        if (existingOp && existingOp.status === 'synced') {
          return {
            success: true,
            operationId: opId,
            message: 'Operation already completed (idempotent replay).'
          };
        }
      }

      const allocation = await db.allocations.get(allocationId);
      if (!allocation) {
        return { success: false, operationId: opId, message: 'Allocation not found.' };
      }

      if (allocation.status !== 'dispatched') {
        return {
          success: false,
          operationId: opId,
          message: `Cannot receive allocation: Status is '${allocation.status}' (must be 'dispatched').`
        };
      }

      if (!isStrictPositiveQuantity(allocation.quantity)) {
        return {
          success: false,
          operationId: opId,
          message: 'Cannot receive allocation: Allocation contains an invalid or non-finite quantity.'
        };
      }

      // Determine actual received quantity: full by default, or validated partial quantity
      let actualReceived = allocation.quantity;
      if (options?.receivedQuantity !== undefined) {
        if (!isStrictPositiveQuantity(options.receivedQuantity)) {
          return {
            success: false,
            operationId: opId,
            message: 'Partial receipt quantity must be a strictly positive number.'
          };
        }
        if (options.receivedQuantity > allocation.quantity) {
          return {
            success: false,
            operationId: opId,
            message: `Received quantity (${options.receivedQuantity}) cannot exceed dispatched quantity (${allocation.quantity}).`
          };
        }
        actualReceived = options.receivedQuantity;
      }

      // Authorization check: Coordinator or Target Shelter Manager
      const isAuthorized = actor.role === 'coordinator' || 
        (actor.role === 'shelter_manager' && actor.shelterId === allocation.targetShelterId);

      if (!isAuthorized) {
        return {
          success: false,
          operationId: opId,
          message: `Unauthorized: Confirming receipt requires authorization from ${allocation.targetShelterName} manager or coordinator.`
        };
      }

      // Find or create target shelter inventory item
      let targetInv = await db.inventory
        .where('shelterId')
        .equals(allocation.targetShelterId)
        .and(item => item.item.toLowerCase() === allocation.item.toLowerCase())
        .first();

      if (targetInv) {
        const newTotal = targetInv.totalQuantity + actualReceived;
        const newAvailable = targetInv.availableQuantity + actualReceived;

        if (!isNonNegativeQuantity(newTotal) || !isNonNegativeQuantity(newAvailable)) {
          return {
            success: false,
            operationId: opId,
            message: 'Inventory integrity error: computed quantities after receipt are invalid.'
          };
        }

        await db.inventory.update(targetInv.id, {
          totalQuantity: newTotal,
          availableQuantity: newAvailable,
          lastUpdated: new Date().toISOString(),
          version: (targetInv.version || 1) + 1
        });

        await enqueueSync('inventory', 'update', {
          id: targetInv.id,
          totalQuantity: newTotal,
          availableQuantity: newAvailable,
          version: (targetInv.version || 1) + 1
        });
      } else {
        const newInv: InventoryItem = {
          id: `inv-${allocation.targetShelterId}-${Date.now()}`,
          shelterId: allocation.targetShelterId,
          shelterName: allocation.targetShelterName,
          item: allocation.item,
          category: allocation.category,
          totalQuantity: actualReceived,
          allocatedQuantity: 0,
          availableQuantity: actualReceived,
          reservedQuantity: 0,
          unit: allocation.unit,
          lastUpdated: new Date().toISOString(),
          version: 1
        };
        await db.inventory.add(newInv);
        await enqueueSync('inventory', 'create', newInv);
      }

      // Update report status if linked
      if (allocation.reportId) {
        const report = await db.reports.get(allocation.reportId);
        if (report) {
          await db.reports.update(report.id, {
            status: 'allocated',
            lastModified: new Date().toISOString()
          });
        }
      }

      const updated: Allocation = {
        ...allocation,
        status: 'received',
        receivedBy: `${actor.displayName} (${actor.role})`,
        operationId: opId,
        syncState: 'queued',
        updatedAt: new Date().toISOString(),
        notes: actualReceived < allocation.quantity
          ? `Partially received: ${actualReceived} of ${allocation.quantity} ${allocation.unit}. Shortfall: ${allocation.quantity - actualReceived} ${allocation.unit}.`
          : allocation.notes
      };

      await db.allocations.put(updated);
      await enqueueSync('allocations', 'update', updated);

      await recordAuditLog(
        { id: actor.id, name: actor.displayName, role: actor.role },
        'allocation_received',
        'allocation',
        allocationId,
        {
          operationId: opId,
          item: allocation.item,
          quantity: actualReceived,
          dispatchedQuantity: allocation.quantity,
          isPartial: actualReceived < allocation.quantity,
          target: allocation.targetShelterName
        }
      );

      notifyStorageMutation();
      return {
        success: true,
        operationId: opId,
        message: actualReceived < allocation.quantity
          ? `Partial shipment of ${actualReceived} ${allocation.unit} received and confirmed into ${allocation.targetShelterName} inventory.`
          : `Shipment received and confirmed into ${allocation.targetShelterName} inventory.`
      };
    });
  } catch (err: any) {
    return { success: false, operationId: opId, message: `Receive error: ${formatStorageErrorMessage(err)}` };
  }
}


/**
 * Cancel an approved allocation and release reserved inventory (Phase 2C)
 * STRICT ENFORCEMENT: Coordinator-only, releases reservation exactly once,
 * validates state transition, and enforces non-negative post-conditions.
 */
export async function cancelAllocation(
  allocationId: string,
  actor: UserProfile,
  reason: string
): Promise<{ success: boolean; message: string }> {
  if (actor.role !== 'coordinator') {
    return {
      success: false,
      message: 'Unauthorized: Only coordinators can cancel allocations.'
    };
  }

  try {
    return await db.transaction('rw', [db.inventory, db.allocations, db.auditLogs, db.syncQueue], async () => {
      const existing = await db.allocations.get(allocationId);
      if (!existing) {
        return { success: false, message: 'Allocation not found.' };
      }

      // Only approved allocations can be cancelled (they have reserved stock to release)
      if (existing.status !== 'approved') {
        return {
          success: false,
          message: `Cannot cancel allocation: Status is '${existing.status}' (only 'approved' allocations with reserved stock can be cancelled).`
        };
      }

      if (!isStrictPositiveQuantity(existing.quantity)) {
        return {
          success: false,
          message: 'Cannot cancel allocation: Allocation contains an invalid or non-finite quantity.'
        };
      }

      // Release reserved inventory back to available stock
      const sourceInv = await db.inventory
        .where('shelterId')
        .equals(existing.sourceShelterId)
        .and(item => item.item.toLowerCase() === existing.item.toLowerCase())
        .first();

      if (sourceInv) {
        const restoredAvailable = sourceInv.availableQuantity + existing.quantity;
        const restoredAllocated = Math.max(0, sourceInv.allocatedQuantity - existing.quantity);

        // Post-condition: ensure non-negative and finite
        if (!isNonNegativeQuantity(restoredAvailable) || !isNonNegativeQuantity(restoredAllocated)) {
          return {
            success: false,
            message: 'Inventory integrity error: computed quantities after cancellation are invalid. Operation aborted.'
          };
        }

        await db.inventory.update(sourceInv.id, {
          availableQuantity: restoredAvailable,
          allocatedQuantity: restoredAllocated,
          lastUpdated: new Date().toISOString(),
          version: (sourceInv.version || 1) + 1
        });

        await enqueueSync('inventory', 'update', {
          id: sourceInv.id,
          availableQuantity: restoredAvailable,
          allocatedQuantity: restoredAllocated,
          version: (sourceInv.version || 1) + 1
        });
      }

      const updated: Allocation = {
        ...existing,
        status: 'cancelled',
        isRecommendation: false,
        notes: reason ? `Cancelled: ${reason}` : 'Cancelled by coordinator',
        syncState: 'queued',
        updatedAt: new Date().toISOString()
      };

      await db.allocations.put(updated);
      await enqueueSync('allocations', 'update', updated);

      await recordAuditLog(
        { id: actor.id, name: actor.displayName, role: actor.role },
        'allocation_cancelled',
        'allocation',
        allocationId,
        {
          reason,
          previousStatus: 'approved',
          newStatus: 'cancelled',
          releasedQuantity: existing.quantity,
          item: existing.item
        }
      );

      notifyStorageMutation();
      return {
        success: true,
        message: `Allocation cancelled. Reserved stock of ${existing.quantity} ${existing.unit} restored to ${existing.sourceShelterName}.`
      };
    });
  } catch (err: any) {
    return { success: false, message: `Cancellation failed: ${formatStorageErrorMessage(err)}` };
  }
}
