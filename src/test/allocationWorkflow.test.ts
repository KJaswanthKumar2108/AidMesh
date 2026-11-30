import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../db';
import { 
  approveAllocation, 
  rejectAllocation, 
  dispatchAllocation, 
  receiveAllocation 
} from '../services/allocationService';
import type { Allocation, InventoryItem, UserProfile } from '../types';

describe('Allocation Workflow & Transactional Inventory Transitions', () => {
  const coordinatorUser: UserProfile = {
    id: 'coord-01',
    email: 'elena@aidmesh.demo',
    displayName: 'Elena Rostova',
    role: 'coordinator'
  };

  beforeEach(async () => {
    await db.inventory.clear();
    await db.allocations.clear();
    await db.syncQueue.clear();
    await db.auditLogs.clear();
    await db.reports.clear();

    // Setup Riverside source inventory with 200 total, 50 available (150 reserved)
    const initialRiversideInv: InventoryItem = {
      id: 'inv-riverside-food',
      shelterId: 'shelter-riverside',
      shelterName: 'Riverside Relief Logistics Hub (Zone B)',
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
    await db.inventory.add(initialRiversideInv);

    // Setup Hope Haven target inventory with 20 available
    const initialHopeInv: InventoryItem = {
      id: 'inv-hope-food',
      shelterId: 'shelter-hope-haven',
      shelterName: 'Hope Haven Emergency Shelter (Zone A)',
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
    await db.inventory.add(initialHopeInv);
  });

  it('approves transfer of 50 packets and reserves stock (available decreases to 0)', async () => {
    const proposedAlloc: Allocation = {
      id: 'alloc-test-01',
      sourceShelterId: 'shelter-riverside',
      sourceShelterName: 'Riverside Relief Logistics Hub (Zone B)',
      targetShelterId: 'shelter-hope-haven',
      targetShelterName: 'Hope Haven Emergency Shelter (Zone A)',
      item: 'food packets',
      category: 'food',
      quantity: 50,
      unit: 'packets',
      urgency: 'critical',
      status: 'proposed',
      isRecommendation: true,
      proposedBy: 'Resource Matcher',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const res = await approveAllocation(proposedAlloc, coordinatorUser);
    expect(res.success).toBe(true);

    // Verify source inventory was updated
    const updatedInv = await db.inventory.get('inv-riverside-food');
    expect(updatedInv?.availableQuantity).toBe(0); // 50 - 50
    expect(updatedInv?.allocatedQuantity).toBe(50); // 0 + 50

    // Verify allocation record
    const updatedAlloc = await db.allocations.get('alloc-test-01');
    expect(updatedAlloc?.status).toBe('approved');
    expect(updatedAlloc?.isRecommendation).toBe(false); // Confirmed by human
    expect(updatedAlloc?.approvedBy).toContain('Elena Rostova');
  });

  it('rejects approval if requested quantity exceeds available stock', async () => {
    const excessiveAlloc: Allocation = {
      id: 'alloc-test-excess',
      sourceShelterId: 'shelter-riverside',
      sourceShelterName: 'Riverside Relief Logistics Hub (Zone B)',
      targetShelterId: 'shelter-hope-haven',
      targetShelterName: 'Hope Haven Emergency Shelter (Zone A)',
      item: 'food packets',
      category: 'food',
      quantity: 90, // Only 50 available!
      unit: 'packets',
      urgency: 'critical',
      status: 'proposed',
      isRecommendation: true,
      proposedBy: 'Resource Matcher',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const res = await approveAllocation(excessiveAlloc, coordinatorUser);
    expect(res.success).toBe(false);
    expect(res.message).toContain('Insufficient stock');
  });

  it('prevents double allocation: second concurrent approval of 50 packets fails', async () => {
    const alloc1: Allocation = {
      id: 'alloc-concurrent-1',
      sourceShelterId: 'shelter-riverside',
      sourceShelterName: 'Riverside Relief Logistics Hub (Zone B)',
      targetShelterId: 'shelter-hope-haven',
      targetShelterName: 'Hope Haven Emergency Shelter (Zone A)',
      item: 'food packets',
      category: 'food',
      quantity: 50,
      unit: 'packets',
      urgency: 'critical',
      status: 'proposed',
      isRecommendation: true,
      proposedBy: 'Resource Matcher',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const alloc2: Allocation = {
      id: 'alloc-concurrent-2',
      sourceShelterId: 'shelter-riverside',
      sourceShelterName: 'Riverside Relief Logistics Hub (Zone B)',
      targetShelterId: 'shelter-summit',
      targetShelterName: 'Summit Point Evacuation Post (Zone C)',
      item: 'food packets',
      category: 'food',
      quantity: 50,
      unit: 'packets',
      urgency: 'high',
      status: 'proposed',
      isRecommendation: true,
      proposedBy: 'Resource Matcher',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const res1 = await approveAllocation(alloc1, coordinatorUser);
    const res2 = await approveAllocation(alloc2, coordinatorUser);

    expect(res1.success).toBe(true);
    expect(res2.success).toBe(false);
    expect(res2.message).toContain('Insufficient stock');
  });

  it('rejects an allocation, updates audit log, and preserves source inventory', async () => {
    const proposed: Allocation = {
      id: 'alloc-to-reject',
      sourceShelterId: 'shelter-riverside',
      sourceShelterName: 'Riverside Relief Logistics Hub (Zone B)',
      targetShelterId: 'shelter-hope-haven',
      targetShelterName: 'Hope Haven Emergency Shelter (Zone A)',
      item: 'food packets',
      category: 'food',
      quantity: 20,
      unit: 'packets',
      urgency: 'medium',
      status: 'proposed',
      isRecommendation: true,
      proposedBy: 'Resource Matcher',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    await db.allocations.add(proposed);

    const res = await rejectAllocation('alloc-to-reject', coordinatorUser, 'Priority reserved for local flood evacuees');
    expect(res.success).toBe(true);

    const updated = await db.allocations.get('alloc-to-reject');
    expect(updated?.status).toBe('rejected');
    expect(updated?.notes).toContain('Priority reserved for local flood evacuees');

    // Source inventory remains 50 available
    const inv = await db.inventory.get('inv-riverside-food');
    expect(inv?.availableQuantity).toBe(50);
  });

  it('full end-to-end verification: 50 packets transferred gives Hope Haven 70 available and leaves 50 shortage', async () => {
    // 1. Initial Hope Haven stock is 20
    const initialHopeInv = await db.inventory.get('inv-hope-food');
    expect(initialHopeInv?.availableQuantity).toBe(20);

    // 2. Propose & approve 50 packets
    const alloc: Allocation = {
      id: 'alloc-e2e-judging',
      sourceShelterId: 'shelter-riverside',
      sourceShelterName: 'Riverside Relief Logistics Hub (Zone B)',
      targetShelterId: 'shelter-hope-haven',
      targetShelterName: 'Hope Haven Emergency Shelter (Zone A)',
      item: 'food packets',
      category: 'food',
      quantity: 50,
      unit: 'packets',
      urgency: 'critical',
      status: 'proposed',
      isRecommendation: true,
      calculationDetails: {
        targetInitialDemand: 120,
        targetCurrentStock: 20,
        initialShortage: 100,
        allocatedFromSurplus: 50,
        remainingShortage: 50,
        sourceAvailableBefore: 50,
        sourceAvailableAfter: 0
      },
      proposedBy: 'Resource Matcher',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    await db.allocations.add(alloc);

    await approveAllocation(alloc, coordinatorUser);
    await dispatchAllocation('alloc-e2e-judging', coordinatorUser);
    await receiveAllocation('alloc-e2e-judging', coordinatorUser);

    // 3. Verify Hope Haven now has 20 + 50 = 70 available stock
    const finalHopeInv = await db.inventory.get('inv-hope-food');
    expect(finalHopeInv?.availableQuantity).toBe(70);
    expect(finalHopeInv?.totalQuantity).toBe(70);

    // 4. Verify remaining shortage is exactly 50 (Demand 120 - Stock 70)
    const remainingShortage = 120 - (finalHopeInv?.availableQuantity || 0);
    expect(remainingShortage).toBe(50);
  });

  describe('Strict Security, Actor Validation & Concurrency Protection', () => {
    const volunteerUser: UserProfile = {
      id: 'vol-99',
      displayName: 'Volunteer Dave',
      email: 'dave@aidmesh.org',
      role: 'volunteer'
    };

    const shelterManagerUser: UserProfile = {
      id: 'mgr-99',
      displayName: 'Manager Hope Haven',
      email: 'manager@aidmesh.org',
      role: 'shelter_manager',
      shelterId: 'shelter-hope-haven'
    };

    it('prevents non-coordinators (volunteers and shelter managers) from approving allocations', async () => {
      const alloc: Allocation = {
        id: 'alloc-auth-check',
        sourceShelterId: 'shelter-riverside',
        sourceShelterName: 'Riverside Hub',
        targetShelterId: 'shelter-hope-haven',
        targetShelterName: 'Hope Haven',
        item: 'food packets',
        category: 'food',
        quantity: 25,
        unit: 'packets',
        urgency: 'critical',
        status: 'proposed',
        isRecommendation: true,
        proposedBy: 'Matcher',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      await db.allocations.add(alloc);

      // Volunteer attempt
      const volRes = await approveAllocation(alloc, volunteerUser);
      expect(volRes.success).toBe(false);
      expect(volRes.message).toContain('Unauthorized: Only regional coordinators');

      // Shelter Manager attempt
      const mgrRes = await approveAllocation(alloc, shelterManagerUser);
      expect(mgrRes.success).toBe(false);
      expect(mgrRes.message).toContain('Unauthorized: Only regional coordinators');

      // Allocation remains 'proposed'
      const checkAlloc = await db.allocations.get('alloc-auth-check');
      expect(checkAlloc?.status).toBe('proposed');
    });

    it('rejects repeated approval attempts on already approved allocation', async () => {
      const alloc: Allocation = {
        id: 'alloc-repeat-check',
        sourceShelterId: 'shelter-riverside',
        sourceShelterName: 'Riverside Hub',
        targetShelterId: 'shelter-hope-haven',
        targetShelterName: 'Hope Haven',
        item: 'food packets',
        category: 'food',
        quantity: 20,
        unit: 'packets',
        urgency: 'high',
        status: 'proposed',
        isRecommendation: true,
        proposedBy: 'Matcher',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      await db.allocations.add(alloc);

      // First approval succeeds
      const res1 = await approveAllocation(alloc, coordinatorUser);
      expect(res1.success).toBe(true);

      // Second approval attempt fails
      const res2 = await approveAllocation(alloc, coordinatorUser);
      expect(res2.success).toBe(false);
      expect(res2.message).toContain('already \'approved\'');
    });

    it('rejects repeated dispatch attempts on already dispatched allocation', async () => {
      const alloc: Allocation = {
        id: 'alloc-repeat-dispatch',
        sourceShelterId: 'shelter-riverside',
        sourceShelterName: 'Riverside Hub',
        targetShelterId: 'shelter-hope-haven',
        targetShelterName: 'Hope Haven',
        item: 'food packets',
        category: 'food',
        quantity: 20,
        unit: 'packets',
        urgency: 'high',
        status: 'proposed',
        isRecommendation: true,
        proposedBy: 'Matcher',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      await db.allocations.add(alloc);

      await approveAllocation(alloc, coordinatorUser);

      // First dispatch succeeds
      const d1 = await dispatchAllocation('alloc-repeat-dispatch', coordinatorUser);
      expect(d1.success).toBe(true);

      // Second dispatch fails
      const d2 = await dispatchAllocation('alloc-repeat-dispatch', coordinatorUser);
      expect(d2.success).toBe(false);
      expect(d2.message).toContain('must be \'approved\'');
    });

    it('handles genuinely concurrent approval attempts via Promise.all with transaction isolation', async () => {
      // 50 packets available at Riverside. Two transfers of 50 packets proposed simultaneously.
      const allocA: Allocation = {
        id: 'alloc-concurrent-a',
        sourceShelterId: 'shelter-riverside',
        sourceShelterName: 'Riverside Hub',
        targetShelterId: 'shelter-hope-haven',
        targetShelterName: 'Hope Haven',
        item: 'food packets',
        category: 'food',
        quantity: 50,
        unit: 'packets',
        urgency: 'critical',
        status: 'proposed',
        isRecommendation: true,
        proposedBy: 'Matcher',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      const allocB: Allocation = {
        id: 'alloc-concurrent-b',
        sourceShelterId: 'shelter-riverside',
        sourceShelterName: 'Riverside Hub',
        targetShelterId: 'shelter-summit',
        targetShelterName: 'Summit Point',
        item: 'food packets',
        category: 'food',
        quantity: 50,
        unit: 'packets',
        urgency: 'critical',
        status: 'proposed',
        isRecommendation: true,
        proposedBy: 'Matcher',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      await db.allocations.bulkAdd([allocA, allocB]);

      // Fire both approvals concurrently
      const [resA, resB] = await Promise.all([
        approveAllocation(allocA, coordinatorUser),
        approveAllocation(allocB, coordinatorUser)
      ]);

      // Exactly ONE must succeed and the other must fail due to stock depletion
      const successCount = [resA, resB].filter(r => r.success).length;
      const failureCount = [resA, resB].filter(r => !r.success).length;

      expect(successCount).toBe(1);
      expect(failureCount).toBe(1);

      // Source inventory must have exactly 0 available and 50 allocated (never negative!)
      const inv = await db.inventory.get('inv-riverside-food');
      expect(inv?.availableQuantity).toBe(0);
      expect(inv?.allocatedQuantity).toBe(50);
    });

    it('releases reserved stock when an approved allocation is rejected', async () => {
      const alloc: Allocation = {
        id: 'alloc-release-test',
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
      await db.allocations.add(alloc);

      // Approve: 50 - 30 = 20 available, 30 allocated
      await approveAllocation(alloc, coordinatorUser);
      let inv = await db.inventory.get('inv-riverside-food');
      expect(inv?.availableQuantity).toBe(20);
      expect(inv?.allocatedQuantity).toBe(30);

      // Reject: Releases 30 back to available stock
      const rejectRes = await rejectAllocation('alloc-release-test', coordinatorUser, 'Transport vehicle broke down');
      expect(rejectRes.success).toBe(true);

      inv = await db.inventory.get('inv-riverside-food');
      expect(inv?.availableQuantity).toBe(50); // Restored!
      expect(inv?.allocatedQuantity).toBe(0); // Released!
    });

    it('strictly conserves total regional inventory across complete transfer lifecycle', async () => {
      const initialSource = await db.inventory.get('inv-riverside-food');
      const initialTarget = await db.inventory.get('inv-hope-food');
      const initialTotal = (initialSource?.totalQuantity || 0) + (initialTarget?.totalQuantity || 0);
      expect(initialTotal).toBe(220); // 200 at Riverside + 20 at Hope Haven

      const transferAlloc: Allocation = {
        id: 'alloc-conservation-check',
        sourceShelterId: 'shelter-riverside',
        sourceShelterName: 'Riverside Hub',
        targetShelterId: 'shelter-hope-haven',
        targetShelterName: 'Hope Haven',
        item: 'food packets',
        category: 'food',
        quantity: 50,
        unit: 'packets',
        urgency: 'critical',
        status: 'proposed',
        isRecommendation: true,
        proposedBy: 'Matcher',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      await db.allocations.add(transferAlloc);

      await approveAllocation(transferAlloc, coordinatorUser);
      await dispatchAllocation('alloc-conservation-check', coordinatorUser);
      await receiveAllocation('alloc-conservation-check', coordinatorUser);

      const finalSource = await db.inventory.get('inv-riverside-food');
      const finalTarget = await db.inventory.get('inv-hope-food');
      const finalTotal = (finalSource?.totalQuantity || 0) + (finalTarget?.totalQuantity || 0);

      // Strict conservation of mass/goods: 150 + 70 = 220
      expect(finalSource?.totalQuantity).toBe(150);
      expect(finalTarget?.totalQuantity).toBe(70);
      expect(finalTotal).toBe(initialTotal);
    });
  });
});
