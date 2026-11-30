import { describe, it, expect, beforeEach } from 'vitest';
import { db, enqueueSync, recordAuditLog } from '../db';
import { generateResourceRecommendations } from '../services/resourceMatching';
import { approveAllocation } from '../services/allocationService';
import { saveReportDraft } from '../services/reportDrafts';
import { deterministicFallbackExtraction, validateExtractedReport } from '../services/aiExtraction';
import type { ReliefReport, Shelter, InventoryItem, UserProfile } from '../types';

describe('Phase 2B.1 Zero-Guess Allocation Safety & Workflow Protection', () => {
  beforeEach(async () => {
    await db.reports.clear();
    await db.inventory.clear();
    await db.allocations.clear();
    await db.syncQueue.clear();
    await db.auditLogs.clear();
  });

  const testShelters: Shelter[] = [
    {
      id: 'shelter-target',
      name: 'Sector 4 Shelter',
      location: { name: 'Sector 4', coordinates: { lat: 37.77, lng: -122.41 } },
      capacity: 200,
      currentOccupancy: 150,
      contactPerson: 'Manager A',
      contactPhone: '555-0101',
      status: 'operational',
      lastStatusUpdate: new Date().toISOString()
    },
    {
      id: 'shelter-source',
      name: 'Central Depot',
      location: { name: 'Central', coordinates: { lat: 37.78, lng: -122.42 } },
      capacity: 500,
      currentOccupancy: 100,
      contactPerson: 'Manager B',
      contactPhone: '555-0102',
      status: 'operational',
      lastStatusUpdate: new Date().toISOString()
    }
  ];

  const sourceInventory: InventoryItem[] = [
    {
      id: 'inv-water-depot',
      shelterId: 'shelter-source',
      shelterName: 'Central Depot',
      item: 'water purification kits',
      category: 'water',
      totalQuantity: 200,
      allocatedQuantity: 0,
      availableQuantity: 200,
      reservedQuantity: 0,
      unit: 'kits',
      lastUpdated: new Date().toISOString(),
      version: 1
    }
  ];

  it('guarantees that an unresolved report with needsClarification: true NEVER enters allocation calculations', () => {
    const rawAmbiguous = deterministicFallbackExtraction('Water problem in Sector 4.');
    expect(rawAmbiguous.quantity).toBeNull();
    expect(rawAmbiguous.needsClarification).toBe(true);

    const unresolvedReport: ReliefReport = {
      id: 'rep-unresolved-1',
      shelterId: 'shelter-target',
      shelterName: 'Sector 4 Shelter',
      reporter: 'Field Volunteer',
      reporterRole: 'volunteer',
      location: 'Sector 4',
      item: rawAmbiguous.item,
      category: rawAmbiguous.category,
      quantity: (rawAmbiguous.quantity as unknown as number) || 0, // Unresolved 0 or null
      unit: rawAmbiguous.unit,
      urgency: 'high',
      peopleAffected: 0,
      description: 'Water problem in Sector 4.',
      timestamp: new Date().toISOString(),
      confidence: rawAmbiguous.confidence,
      inferenceOrigin: 'rule_fallback',
      status: 'validated',
      syncState: 'queued',
      lastModified: new Date().toISOString(),
      version: 1,
      needsClarification: true, // Marked ambiguous
      missingFields: ['quantity']
    };

    // Attempt recommendation generation with unresolved report
    const result = generateResourceRecommendations(
      testShelters,
      sourceInventory,
      [unresolvedReport]
    );

    // Strict Safety Assertion: Zero shortage and zero recommendations
    expect(result.summary.totalShortagesFound).toBe(0);
    expect(result.recommendations.length).toBe(0);
    expect(result.summary.totalUnitsRecommended).toBe(0);
  });

  it('guarantees that non-positive quantities (<= 0) cannot produce allocations or be approved', async () => {
    const zeroReport: ReliefReport = {
      id: 'rep-zero-1',
      shelterId: 'shelter-target',
      shelterName: 'Sector 4 Shelter',
      reporter: 'Field Volunteer',
      reporterRole: 'volunteer',
      location: 'Sector 4',
      item: 'water purification kits',
      category: 'water',
      quantity: 0,
      unit: 'kits',
      urgency: 'high',
      peopleAffected: 0,
      description: 'Zero stock report',
      timestamp: new Date().toISOString(),
      confidence: 0.9,
      inferenceOrigin: 'manual',
      status: 'validated',
      syncState: 'queued',
      lastModified: new Date().toISOString(),
      version: 1,
      needsClarification: false
    };

    const recResult = generateResourceRecommendations(
      testShelters,
      sourceInventory,
      [zeroReport]
    );

    expect(recResult.recommendations.length).toBe(0);

    // Direct approval attempt on invalid allocation
    const coordinator: UserProfile = {
      id: 'coord-1',
      displayName: 'Lead Coordinator',
      email: 'coord@aidmesh.org',
      role: 'coordinator'
    };

    const invalidAlloc = {
      id: 'alloc-invalid',
      sourceShelterId: 'shelter-source',
      sourceShelterName: 'Central Depot',
      targetShelterId: 'shelter-target',
      targetShelterName: 'Sector 4 Shelter',
      item: 'water purification kits',
      category: 'water' as const,
      quantity: 0, // Invalid quantity
      unit: 'kits',
      urgency: 'high' as const,
      status: 'proposed' as const,
      isRecommendation: true,
      proposedBy: 'System',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const approvalResult = await approveAllocation(invalidAlloc, coordinator);
    expect(approvalResult.success).toBe(false);
    expect(approvalResult.message).toContain('Quantity must be a strictly positive number');
  });

  it('demonstrates end-to-end human-in-the-loop workflow: ambiguous extraction -> manual clarification -> persistence -> allocation', async () => {
    // Step 1: Volunteer extracts ambiguous text
    const text = 'Water problem in Sector 4.';
    const extracted = deterministicFallbackExtraction(text);
    expect(extracted.quantity).toBeNull();
    expect(extracted.needsClarification).toBe(true);

    // Step 2: Volunteer corrects missing quantity to 50
    const verifiedQuantity = 50;
    const verifiedUnit = 'kits';

    const confirmedReport: ReliefReport = {
      id: 'rep-clarified-1',
      shelterId: 'shelter-target',
      shelterName: 'Sector 4 Shelter',
      reporter: 'Field Volunteer',
      reporterRole: 'volunteer',
      location: 'Sector 4',
      item: 'water purification kits',
      category: 'water',
      quantity: verifiedQuantity,
      unit: verifiedUnit,
      urgency: 'critical',
      peopleAffected: 60,
      description: text,
      timestamp: new Date().toISOString(),
      confidence: 0.95,
      inferenceOrigin: 'rule_fallback',
      status: 'validated',
      syncState: 'queued',
      lastModified: new Date().toISOString(),
      version: 1,
      needsClarification: false, // Human verified!
      missingFields: [],
      clarificationPrompt: null
    };

    // Step 3: Persist in IndexedDB, enqueue sync, and audit
    await db.reports.put(confirmedReport);
    await enqueueSync('reports', 'create', confirmedReport);
    await recordAuditLog(
      { id: 'vol-1', name: 'Field Volunteer', role: 'volunteer' },
      'report_created',
      'report',
      confirmedReport.id,
      { item: confirmedReport.item, quantity: confirmedReport.quantity, clarified: true }
    );

    // Verify persistence
    const saved = await db.reports.get(confirmedReport.id);
    expect(saved).toBeDefined();
    expect(saved?.quantity).toBe(50);
    expect(saved?.needsClarification).toBe(false);

    // Verify sync queue item
    const queue = await db.syncQueue.toArray();
    expect(queue.length).toBe(1);
    expect(queue[0].payload.quantity).toBe(50);

    // Verify audit log
    const audit = await db.auditLogs.toArray();
    expect(audit.length).toBe(1);
    expect(audit[0].action).toBe('report_created');

    // Step 4: Now allocation recommendation engine can safely match the clarified report
    const matchResult = generateResourceRecommendations(
      testShelters,
      sourceInventory,
      [confirmedReport]
    );

    expect(matchResult.summary.totalShortagesFound).toBe(1);
    expect(matchResult.recommendations.length).toBe(1);
    expect(matchResult.recommendations[0].quantity).toBe(50);
    expect(matchResult.recommendations[0].targetShelterId).toBe('shelter-target');
    expect(matchResult.recommendations[0].sourceShelterId).toBe('shelter-source');
  });

  it('rejects saving report drafts if quantity is non-positive', async () => {
    const initialReport: ReliefReport = {
      id: 'rep-draft-1',
      shelterId: 'shelter-target',
      shelterName: 'Sector 4 Shelter',
      reporter: 'Field Volunteer',
      reporterRole: 'volunteer',
      location: 'Sector 4',
      item: 'water purification kits',
      category: 'water',
      quantity: 50,
      unit: 'kits',
      urgency: 'high',
      peopleAffected: 60,
      description: 'Initial draft',
      timestamp: new Date().toISOString(),
      confidence: 0.9,
      inferenceOrigin: 'manual',
      status: 'validated',
      syncState: 'queued',
      lastModified: new Date().toISOString(),
      version: 1
    };

    await db.reports.put(initialReport);

    // Attempt to save draft with invalid 0 quantity
    await expect(
      saveReportDraft(
        initialReport.id,
        {
          shelterId: 'shelter-target',
          shelterName: 'Sector 4 Shelter',
          location: 'Sector 4',
          item: 'water purification kits',
          category: 'water',
          quantity: 0, // Invalid!
          unit: 'kits',
          urgency: 'high',
          peopleAffected: 60,
          description: 'Updated draft with 0 quantity'
        },
        { id: 'vol-1', displayName: 'Field Volunteer', role: 'volunteer' }
      )
    ).rejects.toThrow('Valid item name and a positive quantity are required');
  });
});
