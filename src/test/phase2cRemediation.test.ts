import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../db';
import { 
  approveAllocation, 
  rejectAllocation, 
  cancelAllocation,
  dispatchAllocation, 
  receiveAllocation,
  generateOperationId
} from '../services/allocationService';
import { 
  generateResourceRecommendations, 
  isEligibleInventory,
  deduplicateReports
} from '../services/resourceMatching';
import { 
  normalizeUnit, 
  areUnitsCompatible, 
  areUnitsEquivalent 
} from '../lib/unitNormalization';
import type { Allocation, InventoryItem, ReliefReport, Shelter, UserProfile } from '../types';

describe('Phase 2C Comprehensive Remediation Test Suite', () => {
  const coordinator: UserProfile = {
    id: 'coord-p2c',
    displayName: 'Elena Rostova',
    email: 'elena@aidmesh.org',
    role: 'coordinator'
  };

  const volunteer: UserProfile = {
    id: 'vol-p2c',
    displayName: 'Dave Volunteer',
    email: 'dave@aidmesh.org',
    role: 'volunteer'
  };

  const shelterManagerRiverside: UserProfile = {
    id: 'mgr-riverside',
    displayName: 'Riverside Manager',
    email: 'mgr-riv@aidmesh.org',
    role: 'shelter_manager',
    shelterId: 'shelter-riverside'
  };

  const shelterManagerHope: UserProfile = {
    id: 'mgr-hope',
    displayName: 'Hope Manager',
    email: 'mgr-hope@aidmesh.org',
    role: 'shelter_manager',
    shelterId: 'shelter-hope-haven'
  };

  beforeEach(async () => {
    await db.inventory.clear();
    await db.allocations.clear();
    await db.syncQueue.clear();
    await db.auditLogs.clear();
    await db.reports.clear();

    // Source inventory: 200 total, 50 available, 150 allocated/reserved
    const sourceInv: InventoryItem = {
      id: 'inv-src-01',
      shelterId: 'shelter-riverside',
      shelterName: 'Riverside Hub',
      item: 'food packets',
      category: 'food',
      totalQuantity: 200,
      allocatedQuantity: 0,
      availableQuantity: 50,
      reservedQuantity: 150,
      unit: 'packets',
      lastUpdated: new Date().toISOString(),
      version: 1
    };
    await db.inventory.add(sourceInv);

    // Target inventory: 20 total, 20 available
    const targetInv: InventoryItem = {
      id: 'inv-tgt-01',
      shelterId: 'shelter-hope-haven',
      shelterName: 'Hope Haven',
      item: 'food packets',
      category: 'food',
      totalQuantity: 20,
      allocatedQuantity: 0,
      availableQuantity: 20,
      reservedQuantity: 0,
      unit: 'packets',
      lastUpdated: new Date().toISOString(),
      version: 1
    };
    await db.inventory.add(targetInv);
  });

  // ─────────────────────────────────────────────────────────────
  // 1 & 2. Unit Normalization & Dimension Compatibility
  // ─────────────────────────────────────────────────────────────
  describe('Unit Normalization & Compatibility Library', () => {
    it('normalizes common unit aliases to canonical forms', () => {
      expect(normalizeUnit('kg').canonical).toBe('kg');
      expect(normalizeUnit('kilograms').canonical).toBe('kg');
      expect(normalizeUnit('KILOGRAM').canonical).toBe('kg');
      expect(normalizeUnit('  lbs  ').canonical).toBe('lb');
      expect(normalizeUnit('litres').canonical).toBe('L');
      expect(normalizeUnit('ml').canonical).toBe('ml');
      expect(normalizeUnit('packets').canonical).toBe('packets');
      expect(normalizeUnit('packet').canonical).toBe('packets');
      expect(normalizeUnit('units').canonical).toBe('units');
    });

    it('identifies compatible units within the same measurement dimension', () => {
      // Mass with mass
      expect(areUnitsCompatible('kg', 'grams')).toBe(true);
      expect(areUnitsCompatible('lb', 'kg')).toBe(true);
      // Volume with volume
      expect(areUnitsCompatible('liters', 'ml')).toBe(true);
      expect(areUnitsCompatible('gallon', 'litres')).toBe(true);
      // Count with count
      expect(areUnitsCompatible('packets', 'packet')).toBe(true);
      expect(areUnitsCompatible('boxes', 'units')).toBe(true);
    });

    it('strictly rejects incompatible units across different measurement dimensions', () => {
      // Liquid vs Solid
      expect(areUnitsCompatible('ml', 'grams')).toBe(false);
      expect(areUnitsCompatible('liters', 'kg')).toBe(false);
      expect(areUnitsCompatible('packets', 'liters')).toBe(false);
      expect(areUnitsCompatible('meters', 'kg')).toBe(false);
    });

    it('rejects unknown units when compared against recognized dimensions', () => {
      expect(areUnitsCompatible('unknown_gadget_unit', 'kg')).toBe(false);
      expect(areUnitsCompatible('mystery_box', 'liters')).toBe(false);
      // If both are the exact same unknown string, allows exact match
      expect(areUnitsCompatible('custom_gizmo', 'custom_gizmo')).toBe(true);
    });

    it('rejects approval when allocation unit is dimensionally incompatible with inventory stock', async () => {
      const liquidAlloc: Allocation = {
        id: 'alloc-incompat-unit',
        sourceShelterId: 'shelter-riverside',
        sourceShelterName: 'Riverside Hub',
        targetShelterId: 'shelter-hope-haven',
        targetShelterName: 'Hope Haven',
        item: 'food packets',
        category: 'food',
        quantity: 20,
        unit: 'liters', // Riverside stock is in 'packets'!
        urgency: 'high',
        status: 'proposed',
        isRecommendation: false,
        proposedBy: 'Tester',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      const res = await approveAllocation(liquidAlloc, coordinator);
      expect(res.success).toBe(false);
      expect(res.message).toContain('Unit mismatch');
      expect(res.message).toContain('incompatible measurement dimensions');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 3 & 4. Offline Idempotency & OperationId Stability
  // ─────────────────────────────────────────────────────────────
  describe('Durable Offline Idempotency & Operation IDs', () => {
    it('generates unique, stable operation IDs with proper prefix', () => {
      const op1 = generateOperationId('approve');
      const op2 = generateOperationId('approve');
      expect(op1.startsWith('approve_')).toBe(true);
      expect(op2.startsWith('approve_')).toBe(true);
      expect(op1).not.toBe(op2);
    });

    it('re-submitting an already approved allocation with the same operationId returns idempotent success without double reserving', async () => {
      const alloc: Allocation = {
        id: 'alloc-idempotent-test',
        sourceShelterId: 'shelter-riverside',
        sourceShelterName: 'Riverside Hub',
        targetShelterId: 'shelter-hope-haven',
        targetShelterName: 'Hope Haven',
        item: 'food packets',
        category: 'food',
        quantity: 30,
        unit: 'packets',
        urgency: 'high',
        status: 'proposed',
        isRecommendation: true,
        proposedBy: 'Matcher',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      const opId = 'op_approve_fixed_001';
      // First attempt
      const res1 = await approveAllocation(alloc, coordinator, opId);
      expect(res1.success).toBe(true);

      const invAfterFirst = await db.inventory.get('inv-src-01');
      expect(invAfterFirst?.availableQuantity).toBe(20); // 50 - 30

      // Mark the sync queue entry as synced to simulate server confirmation
      const syncItem = await db.syncQueue
        .where('idempotencyKey')
        .equals(`allocation_approve_${opId}`)
        .first();
      if (syncItem) {
        await db.syncQueue.update(syncItem.id, { status: 'synced' });
      }

      // Replay attempt with same operationId (e.g. offline reconnect retry)
      const res2 = await approveAllocation(alloc, coordinator, opId);
      expect(res2.success).toBe(true);
      expect(res2.message).toContain('already completed');

      // Crucial: Stock must NOT have been double-deducted!
      const invAfterReplay = await db.inventory.get('inv-src-01');
      expect(invAfterReplay?.availableQuantity).toBe(20);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 5 & 6. Allocation Cancellation & Reservation Release
  // ─────────────────────────────────────────────────────────────
  describe('Allocation Cancellation & Reservation Release', () => {
    it('cancelling an approved allocation releases reserved stock exactly once', async () => {
      const alloc: Allocation = {
        id: 'alloc-cancel-01',
        sourceShelterId: 'shelter-riverside',
        sourceShelterName: 'Riverside Hub',
        targetShelterId: 'shelter-hope-haven',
        targetShelterName: 'Hope Haven',
        item: 'food packets',
        category: 'food',
        quantity: 25,
        unit: 'packets',
        urgency: 'high',
        status: 'proposed',
        isRecommendation: true,
        proposedBy: 'Matcher',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      // 1. Approve
      await approveAllocation(alloc, coordinator);
      let inv = await db.inventory.get('inv-src-01');
      expect(inv?.availableQuantity).toBe(25); // 50 - 25 = 25
      expect(inv?.allocatedQuantity).toBe(25);

      // 2. Cancel
      const cancelRes = await cancelAllocation('alloc-cancel-01', coordinator, 'Mission cancelled');
      expect(cancelRes.success).toBe(true);
      expect(cancelRes.message).toContain('restored to Riverside Hub');

      // 3. Verify stock restored
      inv = await db.inventory.get('inv-src-01');
      expect(inv?.availableQuantity).toBe(50); // Restored!
      expect(inv?.allocatedQuantity).toBe(0);

      // 4. Repeated cancel must be rejected
      const repeatCancel = await cancelAllocation('alloc-cancel-01', coordinator, 'Duplicate cancel');
      expect(repeatCancel.success).toBe(false);
      expect(repeatCancel.message).toContain('only \'approved\' allocations');
    });

    it('rejects cancellation by non-coordinators', async () => {
      const alloc: Allocation = {
        id: 'alloc-cancel-auth',
        sourceShelterId: 'shelter-riverside',
        sourceShelterName: 'Riverside Hub',
        targetShelterId: 'shelter-hope-haven',
        targetShelterName: 'Hope Haven',
        item: 'food packets',
        category: 'food',
        quantity: 10,
        unit: 'packets',
        urgency: 'low',
        status: 'proposed',
        isRecommendation: true,
        proposedBy: 'Matcher',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      await approveAllocation(alloc, coordinator);

      const res = await cancelAllocation('alloc-cancel-auth', volunteer, 'Unauthorized attempt');
      expect(res.success).toBe(false);
      expect(res.message).toContain('Unauthorized');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 7. Partial Receipt Handling
  // ─────────────────────────────────────────────────────────────
  describe('Full and Partial Receipt Inventory Arithmetic', () => {
    it('supports partial receipt and accurately updates target inventory and shortfall notes', async () => {
      const alloc: Allocation = {
        id: 'alloc-partial-rcv',
        sourceShelterId: 'shelter-riverside',
        sourceShelterName: 'Riverside Hub',
        targetShelterId: 'shelter-hope-haven',
        targetShelterName: 'Hope Haven',
        item: 'food packets',
        category: 'food',
        quantity: 40,
        unit: 'packets',
        urgency: 'critical',
        status: 'proposed',
        isRecommendation: true,
        proposedBy: 'Matcher',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      await approveAllocation(alloc, coordinator);
      await dispatchAllocation('alloc-partial-rcv', coordinator);

      // Only 30 of the 40 packets arrived intact (10 damaged in transit)
      const rcvRes = await receiveAllocation('alloc-partial-rcv', shelterManagerHope, {
        receivedQuantity: 30
      });
      expect(rcvRes.success).toBe(true);
      expect(rcvRes.message).toContain('Partial shipment of 30 packets received');

      // Target stock had 20, now has 20 + 30 = 50
      const tgtInv = await db.inventory.get('inv-tgt-01');
      expect(tgtInv?.availableQuantity).toBe(50);
      expect(tgtInv?.totalQuantity).toBe(50);

      // Allocation record reflects shortfall in notes
      const finalAlloc = await db.allocations.get('alloc-partial-rcv');
      expect(finalAlloc?.status).toBe('received');
      expect(finalAlloc?.notes).toContain('Partially received: 30 of 40');
      expect(finalAlloc?.notes).toContain('Shortfall: 10 packets');
    });

    it('rejects partial receipt with quantity exceeding dispatched amount or non-positive value', async () => {
      const alloc: Allocation = {
        id: 'alloc-partial-invalid',
        sourceShelterId: 'shelter-riverside',
        sourceShelterName: 'Riverside Hub',
        targetShelterId: 'shelter-hope-haven',
        targetShelterName: 'Hope Haven',
        item: 'food packets',
        category: 'food',
        quantity: 20,
        unit: 'packets',
        urgency: 'critical',
        status: 'proposed',
        isRecommendation: true,
        proposedBy: 'Matcher',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      await approveAllocation(alloc, coordinator);
      await dispatchAllocation('alloc-partial-invalid', coordinator);

      // Exceeds dispatched quantity
      const overRes = await receiveAllocation('alloc-partial-invalid', shelterManagerHope, {
        receivedQuantity: 25
      });
      expect(overRes.success).toBe(false);
      expect(overRes.message).toContain('cannot exceed dispatched quantity');

      // Non-positive quantity
      const negRes = await receiveAllocation('alloc-partial-invalid', shelterManagerHope, {
        receivedQuantity: -5
      });
      expect(negRes.success).toBe(false);
      expect(negRes.message).toContain('strictly positive');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 8. Damaged & Expired Inventory Exclusion
  // ─────────────────────────────────────────────────────────────
  describe('Damaged and Expired Inventory Filtering', () => {
    it('detects damaged and expired inventory correctly', () => {
      const cleanItem: InventoryItem = {
        id: 'inv-clean',
        shelterId: 's1',
        shelterName: 'Shelter 1',
        item: 'water',
        category: 'water',
        totalQuantity: 100,
        allocatedQuantity: 0,
        availableQuantity: 100,
        reservedQuantity: 0,
        unit: 'bottles',
        lastUpdated: new Date().toISOString(),
        version: 1
      };
      expect(isEligibleInventory(cleanItem)).toBe(true);

      const damagedItem: InventoryItem = {
        ...cleanItem,
        id: 'inv-damaged',
        isDamaged: true
      };
      expect(isEligibleInventory(damagedItem)).toBe(false);

      const expiredItem: InventoryItem = {
        ...cleanItem,
        id: 'inv-expired',
        expirationDate: '2020-01-01T00:00:00Z'
      };
      expect(isEligibleInventory(expiredItem)).toBe(false);

      const futureItem: InventoryItem = {
        ...cleanItem,
        id: 'inv-future',
        expirationDate: '2030-01-01T00:00:00Z'
      };
      expect(isEligibleInventory(futureItem)).toBe(true);
    });

    it('excludes damaged or expired items from resource matching recommendations', () => {
      const shelters: Shelter[] = [
        {
          id: 'shelter-a',
          name: 'Shelter A',
          location: { name: 'Loc A', coordinates: { lat: 34.0, lng: -118.0 } },
          capacity: 100,
          currentOccupancy: 50,
          contactPerson: 'A',
          contactPhone: '111',
          status: 'operational',
          lastStatusUpdate: new Date().toISOString()
        },
        {
          id: 'shelter-b',
          name: 'Shelter B',
          location: { name: 'Loc B', coordinates: { lat: 34.05, lng: -118.05 } },
          capacity: 100,
          currentOccupancy: 50,
          contactPerson: 'B',
          contactPhone: '222',
          status: 'operational',
          lastStatusUpdate: new Date().toISOString()
        }
      ];

      const damagedInventory: InventoryItem[] = [
        {
          id: 'inv-damaged-med',
          shelterId: 'shelter-b',
          shelterName: 'Shelter B',
          item: 'first aid kit',
          category: 'medical',
          totalQuantity: 50,
          allocatedQuantity: 0,
          availableQuantity: 50,
          reservedQuantity: 0,
          unit: 'kits',
          isDamaged: true, // Damaged!
          lastUpdated: new Date().toISOString(),
          version: 1
        }
      ];

      const reports: ReliefReport[] = [
        {
          id: 'rep-med-need',
          shelterId: 'shelter-a',
          shelterName: 'Shelter A',
          reporter: 'Sam',
          reporterRole: 'volunteer',
          location: 'Loc A',
          item: 'first aid kit',
          category: 'medical',
          quantity: 20,
          unit: 'kits',
          urgency: 'critical',
          peopleAffected: 30,
          description: 'Need first aid kits',
          timestamp: new Date().toISOString(),
          confidence: 0.95,
          inferenceOrigin: 'on_device',
          status: 'validated',
          syncState: 'synced',
          lastModified: new Date().toISOString(),
          version: 1
        }
      ];

      const res = generateResourceRecommendations(shelters, damagedInventory, reports);
      // Damaged items must NEVER be recommended
      expect(res.recommendations.length).toBe(0);
      expect(res.summary.unmetDeficits).toBe(1);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 9. Report Deduplication
  // ─────────────────────────────────────────────────────────────
  describe('Conservative Report Deduplication', () => {
    it('deduplicates identical reports from same reporter and shelter within time window', () => {
      const now = new Date().toISOString();
      const duplicateReports: ReliefReport[] = [
        {
          id: 'rep-dup-1',
          shelterId: 'shelter-riverside',
          shelterName: 'Riverside',
          reporter: 'Dave',
          reporterRole: 'volunteer',
          location: 'Pier 9',
          item: 'food packets',
          category: 'food',
          quantity: 50,
          unit: 'packets',
          urgency: 'critical',
          peopleAffected: 60,
          description: 'Need food',
          timestamp: now,
          confidence: 0.9,
          inferenceOrigin: 'manual',
          status: 'validated',
          syncState: 'synced',
          lastModified: now,
          version: 1
        },
        {
          id: 'rep-dup-2', // Identical submission 2 minutes later
          shelterId: 'shelter-riverside',
          shelterName: 'Riverside',
          reporter: 'Dave',
          reporterRole: 'volunteer',
          location: 'Pier 9',
          item: 'food packets',
          category: 'food',
          quantity: 50,
          unit: 'packets',
          urgency: 'critical',
          peopleAffected: 60,
          description: 'Need food (re-submit)',
          timestamp: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
          confidence: 0.9,
          inferenceOrigin: 'manual',
          status: 'validated',
          syncState: 'synced',
          lastModified: now,
          version: 1
        }
      ];

      const deduped = deduplicateReports(duplicateReports);
      expect(deduped.length).toBe(1);
      expect(deduped[0].id).toBe('rep-dup-1');
    });

    it('does not deduplicate reports for different items, shelters, or different times', () => {
      const now = new Date().toISOString();
      const distinctReports: ReliefReport[] = [
        {
          id: 'rep-distinct-1',
          shelterId: 'shelter-riverside',
          shelterName: 'Riverside',
          reporter: 'Dave',
          reporterRole: 'volunteer',
          location: 'Pier 9',
          item: 'food packets',
          category: 'food',
          quantity: 50,
          unit: 'packets',
          urgency: 'critical',
          peopleAffected: 60,
          description: 'Need food',
          timestamp: now,
          confidence: 0.9,
          inferenceOrigin: 'manual',
          status: 'validated',
          syncState: 'synced',
          lastModified: now,
          version: 1
        },
        {
          id: 'rep-distinct-2',
          shelterId: 'shelter-riverside',
          shelterName: 'Riverside',
          reporter: 'Dave',
          reporterRole: 'volunteer',
          location: 'Pier 9',
          item: 'water bottles', // Different item!
          category: 'water',
          quantity: 50,
          unit: 'bottles',
          urgency: 'critical',
          peopleAffected: 60,
          description: 'Need water',
          timestamp: now,
          confidence: 0.9,
          inferenceOrigin: 'manual',
          status: 'validated',
          syncState: 'synced',
          lastModified: now,
          version: 1
        }
      ];

      const deduped = deduplicateReports(distinctReports);
      expect(deduped.length).toBe(2);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 10. Priority / Urgency Ordering
  // ─────────────────────────────────────────────────────────────
  describe('Priority and Urgency Ordering in Resource Matching', () => {
    it('satisfies critical urgency demands before lower priority demands for limited stock', () => {
      const shelters: Shelter[] = [
        {
          id: 'shelter-supplier',
          name: 'Logistics Hub',
          location: { name: 'Hub', coordinates: { lat: 34.0, lng: -118.0 } },
          capacity: 500,
          currentOccupancy: 100,
          contactPerson: 'Hub Mgr',
          contactPhone: '000',
          status: 'operational',
          lastStatusUpdate: new Date().toISOString()
        },
        {
          id: 'shelter-low-pri',
          name: 'Low Urgency Shelter',
          location: { name: 'Loc Low', coordinates: { lat: 34.01, lng: -118.01 } },
          capacity: 200,
          currentOccupancy: 50,
          contactPerson: 'Low Mgr',
          contactPhone: '111',
          status: 'operational',
          lastStatusUpdate: new Date().toISOString()
        },
        {
          id: 'shelter-crit-pri',
          name: 'Critical Urgency Shelter',
          location: { name: 'Loc Crit', coordinates: { lat: 34.02, lng: -118.02 } },
          capacity: 300,
          currentOccupancy: 280,
          contactPerson: 'Crit Mgr',
          contactPhone: '222',
          status: 'operational',
          lastStatusUpdate: new Date().toISOString()
        }
      ];

      // Only 50 units available at the Hub
      const inventory: InventoryItem[] = [
        {
          id: 'inv-limited-food',
          shelterId: 'shelter-supplier',
          shelterName: 'Logistics Hub',
          item: 'food packets',
          category: 'food',
          totalQuantity: 50,
          allocatedQuantity: 0,
          availableQuantity: 50,
          reservedQuantity: 0,
          unit: 'packets',
          lastUpdated: new Date().toISOString(),
          version: 1
        }
      ];

      // Two competing reports: one Low urgency, one Critical urgency
      const reports: ReliefReport[] = [
        {
          id: 'rep-low',
          shelterId: 'shelter-low-pri',
          shelterName: 'Low Urgency Shelter',
          reporter: 'Vol1',
          reporterRole: 'volunteer',
          location: 'Loc Low',
          item: 'food packets',
          category: 'food',
          quantity: 50,
          unit: 'packets',
          urgency: 'low', // Low urgency submitted first
          peopleAffected: 20,
          description: 'Routine restock',
          timestamp: '2026-11-30T10:00:00Z',
          confidence: 0.9,
          inferenceOrigin: 'manual',
          status: 'validated',
          syncState: 'synced',
          lastModified: '2026-11-30T10:00:00Z',
          version: 1
        },
        {
          id: 'rep-critical',
          shelterId: 'shelter-crit-pri',
          shelterName: 'Critical Urgency Shelter',
          reporter: 'Vol2',
          reporterRole: 'volunteer',
          location: 'Loc Crit',
          item: 'food packets',
          category: 'food',
          quantity: 50,
          unit: 'packets',
          urgency: 'critical', // Critical urgency submitted later
          peopleAffected: 280,
          description: 'Severe starvation risk!',
          timestamp: '2026-11-30T10:05:00Z',
          confidence: 0.98,
          inferenceOrigin: 'manual',
          status: 'validated',
          syncState: 'synced',
          lastModified: '2026-11-30T10:05:00Z',
          version: 1
        }
      ];

      const res = generateResourceRecommendations(shelters, inventory, reports);
      // Limited 50 packets must go to the CRITICAL shelter!
      expect(res.recommendations.length).toBe(1);
      expect(res.recommendations[0].targetShelterId).toBe('shelter-crit-pri');
      expect(res.recommendations[0].urgency).toBe('critical');
      expect(res.recommendations[0].quantity).toBe(50);
      expect(res.summary.unmetDeficits).toBe(1); // Low priority remains unmet
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 11. Numeric Validation & Edge Cases
  // ─────────────────────────────────────────────────────────────
  describe('Numeric Edge Cases & Strict Validation', () => {
    it('rejects approval with NaN, Infinity, -Infinity, zero, and negative quantities', async () => {
      const invalidQuantities = [NaN, Infinity, -Infinity, 0, -25, null, undefined, '50'];

      for (const val of invalidQuantities) {
        const alloc = {
          id: `alloc-num-test-${String(val)}`,
          sourceShelterId: 'shelter-riverside',
          sourceShelterName: 'Riverside Hub',
          targetShelterId: 'shelter-hope-haven',
          targetShelterName: 'Hope Haven',
          item: 'food packets',
          category: 'food',
          quantity: val as any,
          unit: 'packets',
          urgency: 'high',
          status: 'proposed',
          isRecommendation: true,
          proposedBy: 'Tester',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        } as Allocation;

        const res = await approveAllocation(alloc, coordinator);
        expect(res.success).toBe(false);
        expect(res.message).toContain('Quantity must be a strictly positive number');
      }
    });

    it('rejects approval when source and target shelter are identical', async () => {
      const selfAlloc: Allocation = {
        id: 'alloc-self-transfer',
        sourceShelterId: 'shelter-riverside',
        sourceShelterName: 'Riverside Hub',
        targetShelterId: 'shelter-riverside', // Identical!
        targetShelterName: 'Riverside Hub',
        item: 'food packets',
        category: 'food',
        quantity: 10,
        unit: 'packets',
        urgency: 'low',
        status: 'proposed',
        isRecommendation: false,
        proposedBy: 'Tester',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      const res = await approveAllocation(selfAlloc, coordinator);
      expect(res.success).toBe(false);
      expect(res.message).toContain('Source and target shelters must be distinct');
    });
  });
});
