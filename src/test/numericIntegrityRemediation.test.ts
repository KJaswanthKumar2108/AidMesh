import { describe, it, expect, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { db } from '../db';
import { isStrictPositiveQuantity, isNonNegativeQuantity } from '../lib/validation';
import { 
  approveAllocation, 
  rejectAllocation, 
  dispatchAllocation, 
  receiveAllocation 
} from '../services/allocationService';
import { saveReportDraft } from '../services/reportDrafts';
import { generateResourceRecommendations } from '../services/resourceMatching';
import { generateCoordinatorBriefing } from '../services/cloudIntelligence';
import type { 
  ReliefReport, 
  Allocation, 
  Shelter, 
  InventoryItem, 
  User 
} from '../types';

describe('Phase 2B.1.2: Strict Numeric Integrity and Downstream Protection', () => {
  const mockCoordinator: User = {
    id: 'coord-1',
    displayName: 'Lead Coordinator',
    role: 'coordinator'
  };

  const mockVolunteer: User = {
    id: 'vol-1',
    displayName: 'Field Volunteer',
    role: 'volunteer'
  };

  beforeEach(async () => {
    await db.reports.clear();
    await db.inventory.clear();
    await db.allocations.clear();
    await db.shelters.clear();
    await db.syncQueue.clear();
    await db.auditLogs.clear();
  });

  // =========================================================================
  // 1. Canonical Validator: isStrictPositiveQuantity & isNonNegativeQuantity
  // =========================================================================
  describe('Canonical Numeric Validators', () => {
    it('isStrictPositiveQuantity accepts only positive, finite numbers', () => {
      expect(isStrictPositiveQuantity(1)).toBe(true);
      expect(isStrictPositiveQuantity(100)).toBe(true);
      expect(isStrictPositiveQuantity(0.001)).toBe(true);
      expect(isStrictPositiveQuantity(999999.99)).toBe(true);

      // Boundary: Zero is non-positive
      expect(isStrictPositiveQuantity(0)).toBe(false);
      expect(isStrictPositiveQuantity(-0)).toBe(false);

      // Negatives
      expect(isStrictPositiveQuantity(-1)).toBe(false);
      expect(isStrictPositiveQuantity(-0.01)).toBe(false);
      expect(isStrictPositiveQuantity(-9999)).toBe(false);

      // Non-finite numbers
      expect(isStrictPositiveQuantity(Infinity)).toBe(false);
      expect(isStrictPositiveQuantity(-Infinity)).toBe(false);
      expect(isStrictPositiveQuantity(NaN)).toBe(false);

      // Null, undefined, strings, booleans, objects
      expect(isStrictPositiveQuantity(null)).toBe(false);
      expect(isStrictPositiveQuantity(undefined)).toBe(false);
      expect(isStrictPositiveQuantity('50')).toBe(false);
      expect(isStrictPositiveQuantity('0')).toBe(false);
      expect(isStrictPositiveQuantity('')).toBe(false);
      expect(isStrictPositiveQuantity('Infinity')).toBe(false);
      expect(isStrictPositiveQuantity(true)).toBe(false);
      expect(isStrictPositiveQuantity(false)).toBe(false);
      expect(isStrictPositiveQuantity({})).toBe(false);
      expect(isStrictPositiveQuantity([])).toBe(false);
      expect(isStrictPositiveQuantity([50])).toBe(false);
    });

    it('isNonNegativeQuantity accepts zero and positive finite numbers', () => {
      expect(isNonNegativeQuantity(0)).toBe(true);
      expect(isNonNegativeQuantity(1)).toBe(true);
      expect(isNonNegativeQuantity(500.5)).toBe(true);

      expect(isNonNegativeQuantity(-0.1)).toBe(false);
      expect(isNonNegativeQuantity(-1)).toBe(false);
      expect(isNonNegativeQuantity(Infinity)).toBe(false);
      expect(isNonNegativeQuantity(-Infinity)).toBe(false);
      expect(isNonNegativeQuantity(NaN)).toBe(false);
      expect(isNonNegativeQuantity(null)).toBe(false);
      expect(isNonNegativeQuantity(undefined)).toBe(false);
      expect(isNonNegativeQuantity('0')).toBe(false);
    });
  });

  // =========================================================================
  // 2. Allocation Service Protection
  // =========================================================================
  describe('allocationService boundary protection', () => {
    const shelterA: Shelter = {
      id: 'shelter-a',
      name: 'Shelter Alpha',
      location: { name: 'Sector 1' },
      capacity: 100,
      currentOccupancy: 80,
      status: 'operational',
      contactPerson: 'Alice',
      contactPhone: '555-0101'
    };

    const shelterB: Shelter = {
      id: 'shelter-b',
      name: 'Shelter Bravo',
      location: { name: 'Sector 2' },
      capacity: 100,
      currentOccupancy: 60,
      status: 'operational',
      contactPerson: 'Bob',
      contactPhone: '555-0102'
    };

    const initialInventory: InventoryItem = {
      id: 'inv-item-1',
      shelterId: 'shelter-a',
      shelterName: 'Shelter Alpha',
      item: 'food packets',
      category: 'food',
      totalQuantity: 200,
      availableQuantity: 100,
      reservedQuantity: 100,
      allocatedQuantity: 0,
      unit: 'packets',
      lastUpdated: new Date().toISOString()
    };

    beforeEach(async () => {
      await db.shelters.bulkPut([shelterA, shelterB]);
      await db.inventory.put(initialInventory);
    });

    it('approveAllocation succeeds for valid positive finite quantity and updates inventory', async () => {
      const validAlloc: Allocation = {
        id: 'alloc-valid-1',
        sourceShelterId: 'shelter-a',
        sourceShelterName: 'Shelter Alpha',
        targetShelterId: 'shelter-b',
        targetShelterName: 'Shelter Bravo',
        item: 'food packets',
        category: 'food',
        quantity: 30,
        unit: 'packets',
        urgency: 'critical',
        status: 'proposed',
        isRecommendation: true,
        proposedBy: 'Matcher Engine',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      await db.allocations.put(validAlloc);

      const res = await approveAllocation(validAlloc, mockCoordinator);
      expect(res.success).toBe(true);

      const updatedAlloc = await db.allocations.get('alloc-valid-1');
      expect(updatedAlloc?.status).toBe('approved');
      expect(updatedAlloc?.quantity).toBe(30);

      const updatedInv = await db.inventory.get('inv-item-1');
      expect(updatedInv?.availableQuantity).toBe(70); // 100 - 30
      expect(updatedInv?.allocatedQuantity).toBe(30);
    });

    it('approveAllocation rejects allocation with zero quantity', async () => {
      const alloc: Allocation = {
        id: 'alloc-zero',
        sourceShelterId: 'shelter-a',
        sourceShelterName: 'Shelter Alpha',
        targetShelterId: 'shelter-b',
        targetShelterName: 'Shelter Bravo',
        item: 'food packets',
        category: 'food',
        quantity: 0,
        unit: 'packets',
        urgency: 'critical',
        status: 'proposed',
        isRecommendation: true,
        proposedBy: 'Matcher Engine',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      await db.allocations.put(alloc);

      const res = await approveAllocation(alloc, mockCoordinator);
      expect(res.success).toBe(false);
      expect(res.message).toMatch(/strictly positive number/);

      const checkInv = await db.inventory.get('inv-item-1');
      expect(checkInv?.availableQuantity).toBe(100); // Unaltered
    });

    it('approveAllocation rejects allocation with negative quantity', async () => {
      const alloc: Allocation = {
        id: 'alloc-neg',
        sourceShelterId: 'shelter-a',
        sourceShelterName: 'Shelter Alpha',
        targetShelterId: 'shelter-b',
        targetShelterName: 'Shelter Bravo',
        item: 'food packets',
        category: 'food',
        quantity: -25,
        unit: 'packets',
        urgency: 'critical',
        status: 'proposed',
        isRecommendation: true,
        proposedBy: 'Matcher Engine',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      await db.allocations.put(alloc);

      const res = await approveAllocation(alloc, mockCoordinator);
      expect(res.success).toBe(false);
      expect(res.message).toMatch(/strictly positive number/);
    });

    it('approveAllocation rejects allocation with NaN or Infinity quantity', async () => {
      const allocNaN = {
        id: 'alloc-nan',
        sourceShelterId: 'shelter-a',
        sourceShelterName: 'Shelter Alpha',
        targetShelterId: 'shelter-b',
        targetShelterName: 'Shelter Bravo',
        item: 'food packets',
        category: 'food',
        quantity: NaN,
        unit: 'packets',
        urgency: 'critical',
        status: 'proposed',
        isRecommendation: true,
        proposedBy: 'Matcher Engine',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      } as unknown as Allocation;
      await db.allocations.put(allocNaN);

      const resNaN = await approveAllocation(allocNaN, mockCoordinator);
      expect(resNaN.success).toBe(false);
      expect(resNaN.message).toMatch(/strictly positive number/);

      const allocInf = {
        ...allocNaN,
        id: 'alloc-inf',
        quantity: Infinity
      } as unknown as Allocation;
      await db.allocations.put(allocInf);

      const resInf = await approveAllocation(allocInf, mockCoordinator);
      expect(resInf.success).toBe(false);
      expect(resInf.message).toMatch(/strictly positive number/);
    });

    it('approveAllocation rejects allocation with null or undefined quantity', async () => {
      const allocNull = {
        id: 'alloc-null',
        sourceShelterId: 'shelter-a',
        sourceShelterName: 'Shelter Alpha',
        targetShelterId: 'shelter-b',
        targetShelterName: 'Shelter Bravo',
        item: 'food packets',
        category: 'food',
        quantity: null,
        unit: 'packets',
        urgency: 'critical',
        status: 'proposed',
        isRecommendation: true,
        proposedBy: 'Matcher Engine',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      } as unknown as Allocation;
      await db.allocations.put(allocNull);

      const resNull = await approveAllocation(allocNull, mockCoordinator);
      expect(resNull.success).toBe(false);
      expect(resNull.message).toMatch(/strictly positive number/);
    });

    it('rejectAllocation verifies quantity before inventory restoration', async () => {
      const approvedAlloc: Allocation = {
        id: 'alloc-approved-1',
        sourceShelterId: 'shelter-a',
        sourceShelterName: 'Shelter Alpha',
        targetShelterId: 'shelter-b',
        targetShelterName: 'Shelter Bravo',
        item: 'food packets',
        category: 'food',
        quantity: 20,
        unit: 'packets',
        urgency: 'critical',
        status: 'approved',
        isRecommendation: true,
        proposedBy: 'Matcher',
        approvedBy: 'Coordinator',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      await db.allocations.put(approvedAlloc);
      // Simulate inventory state after approval (available was 80, allocated was 20)
      await db.inventory.update('inv-item-1', {
        availableQuantity: 80,
        allocatedQuantity: 20
      });

      const res = await rejectAllocation('alloc-approved-1', mockCoordinator, 'Cancelled');
      expect(res.success).toBe(true);

      const invAfter = await db.inventory.get('inv-item-1');
      expect(invAfter?.availableQuantity).toBe(100);
      expect(invAfter?.allocatedQuantity).toBe(0);
    });

    it('dispatchAllocation and receiveAllocation enforce strictly positive quantities', async () => {
      const allocBadQty = {
        id: 'alloc-bad-dispatch',
        sourceShelterId: 'shelter-a',
        sourceShelterName: 'Shelter Alpha',
        targetShelterId: 'shelter-b',
        targetShelterName: 'Shelter Bravo',
        item: 'food packets',
        category: 'food',
        quantity: -10,
        unit: 'packets',
        urgency: 'critical',
        status: 'approved',
        isRecommendation: false,
        proposedBy: 'Matcher',
        approvedBy: 'Coordinator',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      } as unknown as Allocation;
      await db.allocations.put(allocBadQty);

      const dispatchRes = await dispatchAllocation('alloc-bad-dispatch', mockCoordinator);
      expect(dispatchRes.success).toBe(false);
      expect(dispatchRes.message).toMatch(/invalid or non-finite quantity/);

      // Set to dispatched status to test receiveAllocation's quantity check
      await db.allocations.update('alloc-bad-dispatch', { status: 'dispatched' });
      const receiveRes = await receiveAllocation('alloc-bad-dispatch', mockCoordinator);
      expect(receiveRes.success).toBe(false);
      expect(receiveRes.message).toMatch(/invalid or non-finite quantity/);
    });
  });

  // =========================================================================
  // 3. Report Drafts Service Protection (saveReportDraft)
  // =========================================================================
  describe('reportDrafts saveReportDraft protection', () => {
    it('saves confirmed report with valid strict positive quantity', async () => {
      const report: ReliefReport = {
        id: 'rep-draft-1',
        shelterId: 'shelter-a',
        shelterName: 'Shelter Alpha',
        reporter: 'Volunteer 1',
        reporterRole: 'volunteer',
        location: 'Sector 1',
        item: 'blankets',
        category: 'shelter',
        quantity: 50,
        unit: 'pieces',
        urgency: 'high',
        peopleAffected: 25,
        description: 'Need 50 blankets for cold night',
        timestamp: new Date().toISOString(),
        confidence: 0.9,
        inferenceOrigin: 'manual',
        status: 'draft',
        syncState: 'queued',
        lastModified: new Date().toISOString(),
        version: 1,
        isSeededDemo: false
      };
      await db.reports.put(report);

      const saved = await saveReportDraft(
        'rep-draft-1',
        {
          shelterId: 'shelter-a',
          shelterName: 'Shelter Alpha',
          location: 'Sector 1',
          item: 'blankets',
          category: 'shelter',
          quantity: 60,
          unit: 'pieces',
          urgency: 'critical',
          peopleAffected: 30,
          description: 'Updated to 60 blankets needed urgently',
          needsClarification: false
        },
        mockVolunteer,
        'cloud_sync'
      );

      expect(saved.quantity).toBe(60);
      expect(saved.version).toBe(2);
      expect(saved.syncState).toBe('queued');

      const queueItems = await db.syncQueue.toArray();
      const queueItem = queueItems.find(item => item.payload?.id === 'rep-draft-1');
      expect(queueItem?.status).toBe('queued');
    });

    it('rejects confirmed report with non-positive or non-finite quantity', async () => {
      const report: ReliefReport = {
        id: 'rep-draft-2',
        shelterId: 'shelter-a',
        shelterName: 'Shelter Alpha',
        reporter: 'Volunteer 1',
        reporterRole: 'volunteer',
        location: 'Sector 1',
        item: 'water',
        category: 'water',
        quantity: 10,
        unit: 'liters',
        urgency: 'high',
        peopleAffected: 5,
        description: 'Water need',
        timestamp: new Date().toISOString(),
        confidence: 0.9,
        inferenceOrigin: 'manual',
        status: 'draft',
        syncState: 'queued',
        lastModified: new Date().toISOString(),
        version: 1,
        isSeededDemo: false
      };
      await db.reports.put(report);

      // Quantity = 0
      await expect(
        saveReportDraft(
          'rep-draft-2',
          {
            shelterId: 'shelter-a',
            shelterName: 'Shelter Alpha',
            location: 'Sector 1',
            item: 'water',
            category: 'water',
            quantity: 0,
            unit: 'liters',
            urgency: 'high',
            peopleAffected: 5,
            description: 'Zero water',
            needsClarification: false
          },
          mockVolunteer
        )
      ).rejects.toThrow(/positive quantity are required/);

      // Quantity = -10
      await expect(
        saveReportDraft(
          'rep-draft-2',
          {
            shelterId: 'shelter-a',
            shelterName: 'Shelter Alpha',
            location: 'Sector 1',
            item: 'water',
            category: 'water',
            quantity: -10,
            unit: 'liters',
            urgency: 'high',
            peopleAffected: 5,
            description: 'Negative water',
            needsClarification: false
          },
          mockVolunteer
        )
      ).rejects.toThrow(/positive quantity are required/);

      // Quantity = Infinity
      await expect(
        saveReportDraft(
          'rep-draft-2',
          {
            shelterId: 'shelter-a',
            shelterName: 'Shelter Alpha',
            location: 'Sector 1',
            item: 'water',
            category: 'water',
            quantity: Infinity,
            unit: 'liters',
            urgency: 'high',
            peopleAffected: 5,
            description: 'Infinite water',
            needsClarification: false
          },
          mockVolunteer
        )
      ).rejects.toThrow(/positive quantity are required/);

      // Quantity = NaN
      await expect(
        saveReportDraft(
          'rep-draft-2',
          {
            shelterId: 'shelter-a',
            shelterName: 'Shelter Alpha',
            location: 'Sector 1',
            item: 'water',
            category: 'water',
            quantity: NaN,
            unit: 'liters',
            urgency: 'high',
            peopleAffected: 5,
            description: 'NaN water',
            needsClarification: false
          },
          mockVolunteer
        )
      ).rejects.toThrow(/positive quantity are required/);
    });

    it('allows incomplete draft to retain quantity: null with local_only syncState', async () => {
      const report: ReliefReport = {
        id: 'rep-draft-ambiguous',
        shelterId: 'shelter-a',
        shelterName: 'Shelter Alpha',
        reporter: 'Volunteer 1',
        reporterRole: 'volunteer',
        location: 'Sector 1',
        item: 'medical kits',
        category: 'medical',
        quantity: null,
        unit: 'kits',
        urgency: 'critical',
        peopleAffected: null,
        description: 'Urgent medical kits needed',
        timestamp: new Date().toISOString(),
        confidence: 0.6,
        inferenceOrigin: 'on_device',
        status: 'draft',
        syncState: 'local_only',
        lastModified: new Date().toISOString(),
        version: 1,
        isSeededDemo: false,
        needsClarification: true,
        missingFields: ['quantity']
      };
      await db.reports.put(report);

      // Save incomplete draft with quantity: null
      const saved = await saveReportDraft(
        'rep-draft-ambiguous',
        {
          shelterId: 'shelter-a',
          shelterName: 'Shelter Alpha',
          location: 'Sector 1',
          item: 'medical kits',
          category: 'medical',
          quantity: null,
          unit: 'kits',
          urgency: 'critical',
          peopleAffected: null,
          description: 'Still waiting on quantity estimate',
          needsClarification: true,
          missingFields: ['quantity'],
          clarificationPrompt: 'Please verify exact quantity needed.'
        },
        mockVolunteer,
        'cloud_sync' // Client requested cloud_sync, but engine enforces local_only for unconfirmed drafts
      );

      expect(saved.quantity).toBeNull();
      expect(saved.needsClarification).toBe(true);
      expect(saved.syncState).toBe('local_only'); // Protected: never pushed to Firestore

      const queueItems = await db.syncQueue.toArray();
      const queueItem = queueItems.find(item => item.payload?.id === 'rep-draft-ambiguous');
      expect(queueItem?.status).toBe('local_only');
    });
  });

  // =========================================================================
  // 4. Resource Matching Protection (generateResourceRecommendations)
  // =========================================================================
  describe('resourceMatching protection against invalid / unverified quantities', () => {
    const shelters: Shelter[] = [
      {
        id: 'shelter-source',
        name: 'Source Hub',
        location: { name: 'Sector 1', coordinates: { lat: 37.77, lng: -122.41 } },
        capacity: 200,
        currentOccupancy: 50,
        status: 'operational',
        contactPerson: 'Alice',
        contactPhone: '555-0101'
      },
      {
        id: 'shelter-target',
        name: 'Target Station',
        location: { name: 'Sector 2', coordinates: { lat: 37.78, lng: -122.42 } },
        capacity: 200,
        currentOccupancy: 150,
        status: 'operational',
        contactPerson: 'Bob',
        contactPhone: '555-0102'
      }
    ];

    const inventory: InventoryItem[] = [
      {
        id: 'inv-source-food',
        shelterId: 'shelter-source',
        shelterName: 'Source Hub',
        item: 'rice bags',
        category: 'food',
        totalQuantity: 200,
        availableQuantity: 100,
        reservedQuantity: 100,
        allocatedQuantity: 0,
        unit: 'bags',
        lastUpdated: new Date().toISOString()
      },
      {
        id: 'inv-target-food',
        shelterId: 'shelter-target',
        shelterName: 'Target Station',
        item: 'rice bags',
        category: 'food',
        totalQuantity: 10,
        availableQuantity: 10,
        reservedQuantity: 0,
        allocatedQuantity: 0,
        unit: 'bags',
        lastUpdated: new Date().toISOString()
      }
    ];

    it('matches valid confirmed reports with strict positive quantities', () => {
      const validReport: ReliefReport = {
        id: 'rep-valid-demand',
        shelterId: 'shelter-target',
        shelterName: 'Target Station',
        reporter: 'Field Lead',
        reporterRole: 'volunteer',
        location: 'Sector 2',
        item: 'rice bags',
        category: 'food',
        quantity: 50,
        unit: 'bags',
        urgency: 'critical',
        peopleAffected: 100,
        description: 'Need 50 rice bags',
        timestamp: new Date().toISOString(),
        confidence: 0.95,
        inferenceOrigin: 'manual',
        status: 'validated',
        syncState: 'synced',
        lastModified: new Date().toISOString(),
        version: 1,
        isSeededDemo: false,
        needsClarification: false
      };

      const result = generateResourceRecommendations(shelters, inventory, [validReport], []);
      expect(result.recommendations.length).toBe(1);
      const rec = result.recommendations[0];
      expect(rec.quantity).toBe(40); // 50 demanded - 10 on-hand = 40 shortage
      expect(rec.sourceShelterId).toBe('shelter-source');
      expect(result.summary.totalShortagesFound).toBe(1);
    });

    it('completely ignores reports with needsClarification: true', () => {
      const ambiguousReport: ReliefReport = {
        id: 'rep-ambiguous-demand',
        shelterId: 'shelter-target',
        shelterName: 'Target Station',
        reporter: 'Field Lead',
        reporterRole: 'volunteer',
        location: 'Sector 2',
        item: 'rice bags',
        category: 'food',
        quantity: 50, // Even if numeric, needsClarification blocks it
        unit: 'bags',
        urgency: 'critical',
        peopleAffected: null,
        description: 'Unverified need',
        timestamp: new Date().toISOString(),
        confidence: 0.5,
        inferenceOrigin: 'on_device',
        status: 'validated',
        syncState: 'local_only',
        lastModified: new Date().toISOString(),
        version: 1,
        isSeededDemo: false,
        needsClarification: true,
        missingFields: ['urgency']
      };

      const result = generateResourceRecommendations(shelters, inventory, [ambiguousReport], []);
      expect(result.recommendations.length).toBe(0);
      expect(result.summary.totalShortagesFound).toBe(0);
    });

    it('completely ignores reports with null, NaN, Infinity, zero, or negative quantity', () => {
      const baseReport: ReliefReport = {
        id: 'rep-base',
        shelterId: 'shelter-target',
        shelterName: 'Target Station',
        reporter: 'Field Lead',
        reporterRole: 'volunteer',
        location: 'Sector 2',
        item: 'rice bags',
        category: 'food',
        quantity: null,
        unit: 'bags',
        urgency: 'critical',
        peopleAffected: 50,
        description: 'Test report',
        timestamp: new Date().toISOString(),
        confidence: 0.9,
        inferenceOrigin: 'manual',
        status: 'validated',
        syncState: 'synced',
        lastModified: new Date().toISOString(),
        version: 1,
        isSeededDemo: false,
        needsClarification: false
      };

      const badQuantities = [null, NaN, Infinity, -Infinity, 0, -10, -0.01];

      for (const q of badQuantities) {
        const report = { ...baseReport, id: `rep-bad-${q}`, quantity: q as unknown as number };
        const result = generateResourceRecommendations(shelters, inventory, [report], []);
        expect(result.recommendations.length).toBe(0);
        expect(result.summary.totalShortagesFound).toBe(0);
      }
    });

    it('inbound allocations with non-finite or invalid quantity do not corrupt calculations', () => {
      const validReport: ReliefReport = {
        id: 'rep-valid-with-inbound',
        shelterId: 'shelter-target',
        shelterName: 'Target Station',
        reporter: 'Field Lead',
        reporterRole: 'volunteer',
        location: 'Sector 2',
        item: 'rice bags',
        category: 'food',
        quantity: 50,
        unit: 'bags',
        urgency: 'critical',
        peopleAffected: 100,
        description: 'Need 50 rice bags',
        timestamp: new Date().toISOString(),
        confidence: 0.95,
        inferenceOrigin: 'manual',
        status: 'validated',
        syncState: 'synced',
        lastModified: new Date().toISOString(),
        version: 1,
        isSeededDemo: false,
        needsClarification: false
      };

      const corruptInboundAlloc = {
        id: 'alloc-corrupt-inbound',
        sourceShelterId: 'shelter-source',
        sourceShelterName: 'Source Hub',
        targetShelterId: 'shelter-target',
        targetShelterName: 'Target Station',
        item: 'rice bags',
        category: 'food',
        quantity: NaN, // Corrupt inbound allocation
        unit: 'bags',
        urgency: 'critical',
        status: 'approved',
        isRecommendation: false,
        proposedBy: 'Matcher',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      } as unknown as Allocation;

      const result = generateResourceRecommendations(shelters, inventory, [validReport], [corruptInboundAlloc]);
      expect(result.recommendations.length).toBe(1);
      expect(result.recommendations[0].quantity).toBe(40);
      expect(Number.isFinite(result.recommendations[0].quantity)).toBe(true);
    });
  });

  // =========================================================================
  // 5. Cloud Intelligence Synthesis Protection (generateCoordinatorBriefing)
  // =========================================================================
  describe('cloudIntelligence deterministic briefing synthesis protection', () => {
    it('filters out reports with needsClarification: true or invalid quantities', async () => {
      const shelters: Shelter[] = [
        {
          id: 'shelter-1',
          name: 'Sector 1 Shelter',
          location: { name: 'Sector 1' },
          capacity: 100,
          currentOccupancy: 80,
          status: 'operational',
          contactPerson: 'Alice',
          contactPhone: '555-0101'
        }
      ];

      const inventory: InventoryItem[] = [
        {
          id: 'inv-1',
          shelterId: 'shelter-1',
          shelterName: 'Sector 1 Shelter',
          item: 'water bottles',
          category: 'water',
          totalQuantity: 100,
          availableQuantity: 50,
          reservedQuantity: 50,
          allocatedQuantity: 0,
          unit: 'bottles',
          lastUpdated: new Date().toISOString()
        }
      ];

      const reports: ReliefReport[] = [
        {
          id: 'rep-valid',
          shelterId: 'shelter-1',
          shelterName: 'Sector 1 Shelter',
          reporter: 'Vol',
          reporterRole: 'volunteer',
          location: 'Sector 1',
          item: 'water bottles',
          category: 'water',
          quantity: 30,
          unit: 'bottles',
          urgency: 'critical',
          peopleAffected: 50,
          description: 'Valid need',
          timestamp: new Date().toISOString(),
          confidence: 0.95,
          inferenceOrigin: 'manual',
          status: 'validated',
          syncState: 'synced',
          lastModified: new Date().toISOString(),
          version: 1,
          isSeededDemo: false,
          needsClarification: false
        },
        {
          id: 'rep-ambiguous',
          shelterId: 'shelter-1',
          shelterName: 'Sector 1 Shelter',
          reporter: 'Vol',
          reporterRole: 'volunteer',
          location: 'Sector 1',
          item: 'water bottles',
          category: 'water',
          quantity: null,
          unit: 'bottles',
          urgency: 'critical',
          peopleAffected: null,
          description: 'Ambiguous need',
          timestamp: new Date().toISOString(),
          confidence: 0.5,
          inferenceOrigin: 'on_device',
          status: 'draft',
          syncState: 'local_only',
          lastModified: new Date().toISOString(),
          version: 1,
          isSeededDemo: false,
          needsClarification: true
        },
        {
          id: 'rep-nan',
          shelterId: 'shelter-1',
          shelterName: 'Sector 1 Shelter',
          reporter: 'Vol',
          reporterRole: 'volunteer',
          location: 'Sector 1',
          item: 'water bottles',
          category: 'water',
          quantity: NaN as unknown as number,
          unit: 'bottles',
          urgency: 'critical',
          peopleAffected: null,
          description: 'NaN quantity',
          timestamp: new Date().toISOString(),
          confidence: 0.5,
          inferenceOrigin: 'manual',
          status: 'draft',
          syncState: 'local_only',
          lastModified: new Date().toISOString(),
          version: 1,
          isSeededDemo: false,
          needsClarification: false
        }
      ];

      const briefing = await generateCoordinatorBriefing(shelters, inventory, reports);
      expect(briefing).toBeDefined();
      expect(briefing.executiveSummary).toContain('1 active relief sectors monitored');
      // Should not crash and should properly flag duplicates without NaN contamination
      expect(Array.isArray(briefing.duplicateReportsFlagged)).toBe(true);
    });
  });

  // =========================================================================
  // 6. UI Accumulator Resilience (Analytics & Dashboard calculation models)
  // =========================================================================
  describe('UI accumulator arithmetic resilience', () => {
    it('categoryCounts and totalShortageUnits do not get poisoned by NaN, null, or Infinity', () => {
      const testReports: Partial<ReliefReport>[] = [
        { category: 'food', quantity: 50, needsClarification: false },
        { category: 'food', quantity: null, needsClarification: true },
        { category: 'food', quantity: undefined, needsClarification: false },
        { category: 'food', quantity: NaN, needsClarification: false },
        { category: 'food', quantity: Infinity, needsClarification: false },
        { category: 'food', quantity: -20, needsClarification: false },
        { category: 'food', quantity: 0, needsClarification: false },
        { category: 'water', quantity: 100, needsClarification: false }
      ];

      const categoryCounts: Record<string, number> = { food: 0, water: 0 };

      // Protected logic mirroring AnalyticsReports.tsx
      testReports.forEach(r => {
        const safeQty = isStrictPositiveQuantity(r.quantity) && !r.needsClarification ? r.quantity : 0;
        if (r.category && categoryCounts[r.category] !== undefined) {
          categoryCounts[r.category] += safeQty;
        }
      });

      expect(categoryCounts.food).toBe(50);
      expect(categoryCounts.water).toBe(100);
      expect(Number.isFinite(categoryCounts.food)).toBe(true);
      expect(Number.isFinite(categoryCounts.water)).toBe(true);
      expect(isNaN(categoryCounts.food)).toBe(false);
    });
  });
});
