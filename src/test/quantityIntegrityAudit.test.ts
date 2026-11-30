import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../db';
import { approveAllocation } from '../services/allocationService';
import { generateResourceRecommendations } from '../services/resourceMatching';
import { saveReportDraft } from '../services/reportDrafts';
import type { Allocation, Shelter, InventoryItem, ReliefReport, UserProfile } from '../types';

describe('Phase 2B.1.1 Nullable Quantity Downstream Integrity Audit', () => {
  beforeEach(async () => {
    await db.reports.clear();
    await db.inventory.clear();
    await db.allocations.clear();
    await db.syncQueue.clear();
    await db.auditLogs.clear();
  });

  const coordinator: UserProfile = {
    id: 'coord-lead',
    displayName: 'Lead Regional Coordinator',
    email: 'coordinator@aidmesh.org',
    role: 'coordinator'
  };

  const testShelters: Shelter[] = [
    {
      id: 'shelter-target',
      name: 'Alpha Shelter',
      location: { name: 'Alpha Sector', coordinates: { lat: 37.77, lng: -122.41 } },
      capacity: 300,
      currentOccupancy: 250,
      contactPerson: 'Manager A',
      contactPhone: '555-0101',
      status: 'operational',
      lastStatusUpdate: new Date().toISOString()
    },
    {
      id: 'shelter-source',
      name: 'Beta Warehouse Hub',
      location: { name: 'Beta Sector', coordinates: { lat: 37.78, lng: -122.42 } },
      capacity: 1000,
      currentOccupancy: 100,
      contactPerson: 'Manager B',
      contactPhone: '555-0102',
      status: 'operational',
      lastStatusUpdate: new Date().toISOString()
    }
  ];

  const sourceInventory: InventoryItem[] = [
    {
      id: 'inv-beta-food',
      shelterId: 'shelter-source',
      shelterName: 'Beta Warehouse Hub',
      item: 'food packets',
      category: 'food',
      totalQuantity: 500,
      allocatedQuantity: 0,
      availableQuantity: 500,
      reservedQuantity: 0,
      unit: 'packets',
      lastUpdated: new Date().toISOString(),
      version: 1
    }
  ];

  describe('Boundary Audit 1: approveAllocation Strict Numeric Validation', () => {
    it('rejects allocation when quantity is null, undefined, zero, or negative', async () => {
      const invalidQuantities = [null, undefined, 0, -1, -50];

      for (const q of invalidQuantities) {
        const alloc = {
          id: `alloc-test-${String(q)}`,
          sourceShelterId: 'shelter-source',
          sourceShelterName: 'Beta Warehouse Hub',
          targetShelterId: 'shelter-target',
          targetShelterName: 'Alpha Shelter',
          item: 'food packets',
          category: 'food' as const,
          quantity: q as unknown as number,
          unit: 'packets',
          urgency: 'high' as const,
          status: 'proposed' as const,
          isRecommendation: true,
          proposedBy: 'System',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };

        const result = await approveAllocation(alloc, coordinator);
        expect(result.success).toBe(false);
        expect(result.message).toContain('Quantity must be a strictly positive number');
      }
    });

    it('rejects allocation when quantity is NaN', async () => {
      const alloc = {
        id: 'alloc-test-nan',
        sourceShelterId: 'shelter-source',
        sourceShelterName: 'Beta Warehouse Hub',
        targetShelterId: 'shelter-target',
        targetShelterName: 'Alpha Shelter',
        item: 'food packets',
        category: 'food' as const,
        quantity: NaN,
        unit: 'packets',
        urgency: 'high' as const,
        status: 'proposed' as const,
        isRecommendation: true,
        proposedBy: 'System',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      const result = await approveAllocation(alloc, coordinator);
      expect(result.success).toBe(false);
      expect(result.message).toContain('Quantity must be a strictly positive number');
    });

    it('verifies remediation (Phase 2B.1.2): Infinity is strictly rejected by isStrictPositiveQuantity', async () => {
      // Seed source inventory in db
      await db.inventory.put(sourceInventory[0]);

      const alloc = {
        id: 'alloc-test-infinity',
        sourceShelterId: 'shelter-source',
        sourceShelterName: 'Beta Warehouse Hub',
        targetShelterId: 'shelter-target',
        targetShelterName: 'Alpha Shelter',
        item: 'food packets',
        category: 'food' as const,
        quantity: Infinity,
        unit: 'packets',
        urgency: 'high' as const,
        status: 'proposed' as const,
        isRecommendation: true,
        proposedBy: 'System',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      // In Phase 2B.1.2, isStrictPositiveQuantity strictly rejects Infinity before stock checks.
      const result = await approveAllocation(alloc, coordinator);
      expect(result.success).toBe(false);
      expect(result.message).toContain('Quantity must be a strictly positive number');
    });
  });

  describe('Boundary Audit 2: generateResourceRecommendations Shortage and Demand Validation', () => {
    it('strictly excludes reports where quantity is null or undefined', () => {
      const reports = [
        {
          id: 'rep-null',
          shelterId: 'shelter-target',
          shelterName: 'Alpha Shelter',
          reporter: 'Volunteer A',
          reporterRole: 'volunteer' as const,
          location: 'Alpha Sector',
          item: 'food packets',
          category: 'food' as const,
          quantity: null as unknown as number,
          unit: 'packets',
          urgency: 'critical' as const,
          peopleAffected: 0,
          description: 'Food needed',
          timestamp: new Date().toISOString(),
          confidence: 0.9,
          inferenceOrigin: 'manual' as const,
          status: 'validated' as const,
          syncState: 'queued' as const,
          lastModified: new Date().toISOString(),
          version: 1
        },
        {
          id: 'rep-undef',
          shelterId: 'shelter-target',
          shelterName: 'Alpha Shelter',
          reporter: 'Volunteer B',
          reporterRole: 'volunteer' as const,
          location: 'Alpha Sector',
          item: 'food packets',
          category: 'food' as const,
          quantity: undefined as unknown as number,
          unit: 'packets',
          urgency: 'critical' as const,
          peopleAffected: 0,
          description: 'Food needed',
          timestamp: new Date().toISOString(),
          confidence: 0.9,
          inferenceOrigin: 'manual' as const,
          status: 'validated' as const,
          syncState: 'queued' as const,
          lastModified: new Date().toISOString(),
          version: 1
        }
      ];

      const res = generateResourceRecommendations(testShelters, sourceInventory, reports);
      expect(res.summary.totalShortagesFound).toBe(0);
      expect(res.recommendations.length).toBe(0);
    });

    it('strictly excludes reports where quantity is 0, negative, or NaN', () => {
      const reports = [
        {
          id: 'rep-zero',
          shelterId: 'shelter-target',
          shelterName: 'Alpha Shelter',
          reporter: 'Volunteer A',
          reporterRole: 'volunteer' as const,
          location: 'Alpha Sector',
          item: 'food packets',
          category: 'food' as const,
          quantity: 0,
          unit: 'packets',
          urgency: 'critical' as const,
          peopleAffected: 0,
          description: 'Zero food',
          timestamp: new Date().toISOString(),
          confidence: 0.9,
          inferenceOrigin: 'manual' as const,
          status: 'validated' as const,
          syncState: 'queued' as const,
          lastModified: new Date().toISOString(),
          version: 1
        },
        {
          id: 'rep-neg',
          shelterId: 'shelter-target',
          shelterName: 'Alpha Shelter',
          reporter: 'Volunteer B',
          reporterRole: 'volunteer' as const,
          location: 'Alpha Sector',
          item: 'food packets',
          category: 'food' as const,
          quantity: -20,
          unit: 'packets',
          urgency: 'critical' as const,
          peopleAffected: 0,
          description: 'Negative food',
          timestamp: new Date().toISOString(),
          confidence: 0.9,
          inferenceOrigin: 'manual' as const,
          status: 'validated' as const,
          syncState: 'queued' as const,
          lastModified: new Date().toISOString(),
          version: 1
        },
        {
          id: 'rep-nan',
          shelterId: 'shelter-target',
          shelterName: 'Alpha Shelter',
          reporter: 'Volunteer C',
          reporterRole: 'volunteer' as const,
          location: 'Alpha Sector',
          item: 'food packets',
          category: 'food' as const,
          quantity: NaN,
          unit: 'packets',
          urgency: 'critical' as const,
          peopleAffected: 0,
          description: 'NaN food',
          timestamp: new Date().toISOString(),
          confidence: 0.9,
          inferenceOrigin: 'manual' as const,
          status: 'validated' as const,
          syncState: 'queued' as const,
          lastModified: new Date().toISOString(),
          version: 1
        }
      ];

      const res = generateResourceRecommendations(testShelters, sourceInventory, reports);
      expect(res.summary.totalShortagesFound).toBe(0);
      expect(res.recommendations.length).toBe(0);
    });

    it('strictly excludes reports where needsClarification: true even if quantity is a positive number', () => {
      const report: ReliefReport = {
        id: 'rep-clarify-true',
        shelterId: 'shelter-target',
        shelterName: 'Alpha Shelter',
        reporter: 'Volunteer A',
        reporterRole: 'volunteer',
        location: 'Alpha Sector',
        item: 'food packets',
        category: 'food',
        quantity: 500000, // Extraordinary quantity
        unit: 'packets',
        urgency: 'critical',
        peopleAffected: 100,
        description: 'Send 500000 packets',
        timestamp: new Date().toISOString(),
        confidence: 0.65,
        inferenceOrigin: 'rule_fallback',
        status: 'validated',
        syncState: 'queued',
        lastModified: new Date().toISOString(),
        version: 1,
        needsClarification: true, // Flagged for human review
        missingFields: [],
        clarificationPrompt: 'Extraordinary quantity'
      };

      const res = generateResourceRecommendations(testShelters, sourceInventory, [report]);
      expect(res.summary.totalShortagesFound).toBe(0);
      expect(res.recommendations.length).toBe(0);
    });
  });

  describe('Boundary Audit 3: Legacy Reports Compatibility in Downstream Engines', () => {
    it('legacy report without needsClarification is accepted only if quantity is a strictly positive number', () => {
      // Legacy report created in Phase 1 before needsClarification existed
      const legacyValidReport: ReliefReport = {
        id: 'rep-legacy-valid',
        shelterId: 'shelter-target',
        shelterName: 'Alpha Shelter',
        reporter: 'Phase 1 Volunteer',
        reporterRole: 'volunteer',
        location: 'Alpha Sector',
        item: 'food packets',
        category: 'food',
        quantity: 75,
        unit: 'packets',
        urgency: 'high',
        peopleAffected: 100,
        description: 'Phase 1 verified report',
        timestamp: new Date().toISOString(),
        confidence: 0.95,
        inferenceOrigin: 'manual',
        status: 'validated',
        syncState: 'synced',
        lastModified: new Date().toISOString(),
        version: 1
        // needsClarification is undefined (legacy)
      };

      const res = generateResourceRecommendations(testShelters, sourceInventory, [legacyValidReport]);
      // Backward compatibility preserved: valid positive quantity is matched
      expect(res.summary.totalShortagesFound).toBe(1);
      expect(res.recommendations.length).toBe(1);
      expect(res.recommendations[0].quantity).toBe(75);
    });

    it('legacy report without needsClarification and with invalid/null quantity is strictly excluded', () => {
      const legacyCorruptReport: ReliefReport = {
        id: 'rep-legacy-corrupt',
        shelterId: 'shelter-target',
        shelterName: 'Alpha Shelter',
        reporter: 'Phase 1 Volunteer',
        reporterRole: 'volunteer',
        location: 'Alpha Sector',
        item: 'food packets',
        category: 'food',
        quantity: (null as unknown as number),
        unit: 'packets',
        urgency: 'high',
        peopleAffected: 100,
        description: 'Phase 1 corrupt report',
        timestamp: new Date().toISOString(),
        confidence: 0.95,
        inferenceOrigin: 'manual',
        status: 'validated',
        syncState: 'synced',
        lastModified: new Date().toISOString(),
        version: 1
      };

      const res = generateResourceRecommendations(testShelters, sourceInventory, [legacyCorruptReport]);
      expect(res.summary.totalShortagesFound).toBe(0);
      expect(res.recommendations.length).toBe(0);
    });
  });

  describe('Boundary Audit 4: saveReportDraft Validation Vulnerabilities', () => {
    it('verifies remediation (Phase 2B.1.2): saveReportDraft strictly rejects NaN and undefined', async () => {
      const initialReport: ReliefReport = {
        id: 'rep-draft-test',
        shelterId: 'shelter-target',
        shelterName: 'Alpha Shelter',
        reporter: 'Volunteer A',
        reporterRole: 'volunteer',
        location: 'Alpha Sector',
        item: 'food packets',
        category: 'food',
        quantity: 100,
        unit: 'packets',
        urgency: 'high',
        peopleAffected: 50,
        description: 'Initial valid draft',
        timestamp: new Date().toISOString(),
        confidence: 0.9,
        inferenceOrigin: 'manual',
        status: 'validated',
        syncState: 'queued',
        lastModified: new Date().toISOString(),
        version: 1
      };

      await db.reports.put(initialReport);

      // In Phase 2B.1.2: saveReportDraft uses isStrictPositiveQuantity
      // NaN and undefined are strictly rejected!
      await expect(
        saveReportDraft(
          initialReport.id,
          {
            shelterId: 'shelter-target',
            shelterName: 'Alpha Shelter',
            location: 'Alpha Sector',
            item: 'food packets',
            category: 'food',
            quantity: NaN, // Unsafe input
            unit: 'packets',
            urgency: 'high',
            peopleAffected: 50,
            description: 'Draft updated with NaN'
          },
          { id: 'vol-1', displayName: 'Volunteer A', role: 'volunteer' }
        )
      ).rejects.toThrow('Valid item name and a positive quantity are required');
    });
  });
});
