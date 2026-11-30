import { describe, it, expect } from 'vitest';
import { 
  generateResourceRecommendations, 
  calculateDistanceKm 
} from '../services/resourceMatching';
import type { Shelter, InventoryItem, ReliefReport, Allocation } from '../types';

describe('Resource Matching Engine & 120/20 vs 200/50 Hackathon Scenario', () => {
  const shelters: Shelter[] = [
    {
      id: 'shelter-hope-haven',
      name: 'Hope Haven Emergency Shelter (Zone A)',
      location: {
        name: 'North District Community Center, Sector 4',
        coordinates: { lat: 34.0522, lng: -118.2437 }
      },
      capacity: 350,
      currentOccupancy: 310,
      contactPerson: 'Marcus Vance',
      contactPhone: '+1 (555) 019-2831',
      status: 'operational',
      lastStatusUpdate: new Date().toISOString()
    },
    {
      id: 'shelter-riverside',
      name: 'Riverside Relief Logistics Hub (Zone B)',
      location: {
        name: 'Riverside Warehouse Complex, Pier 9',
        coordinates: { lat: 34.0833, lng: -118.2917 }
      },
      capacity: 600,
      currentOccupancy: 220,
      contactPerson: 'Elena Rostova',
      contactPhone: '+1 (555) 019-8472',
      status: 'operational',
      lastStatusUpdate: new Date().toISOString()
    },
    {
      id: 'shelter-summit',
      name: 'Summit Point Evacuation Post (Zone C)',
      location: {
        name: 'Highland High Gymnasium, Sector 12',
        coordinates: { lat: 34.1205, lng: -118.3150 }
      },
      capacity: 180,
      currentOccupancy: 175,
      contactPerson: 'David Chen',
      contactPhone: '+1 (555) 019-4519',
      status: 'at_capacity',
      lastStatusUpdate: new Date().toISOString()
    }
  ];

  const inventory: InventoryItem[] = [
    // Hope Haven: 20 available
    {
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
    },
    // Riverside Hub: 200 total, 150 reserved, 50 available for transfer
    {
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
    }
  ];

  const reports: ReliefReport[] = [
    // Hope Haven demands 120 food packets
    {
      id: 'rep-hope-001',
      shelterId: 'shelter-hope-haven',
      shelterName: 'Hope Haven Emergency Shelter (Zone A)',
      reporter: 'Sarah Jenkins',
      reporterRole: 'volunteer',
      location: 'North District Sector 4',
      item: 'food packets',
      category: 'food',
      quantity: 120,
      unit: 'packets',
      urgency: 'critical',
      peopleAffected: 180,
      description: 'Need 120 food packets',
      timestamp: new Date().toISOString(),
      confidence: 0.96,
      inferenceOrigin: 'on_device',
      status: 'validated',
      syncState: 'synced',
      lastModified: new Date().toISOString(),
      version: 1
    }
  ];

  it('correctly calculates initial shortage = 100 (120 demand - 20 on hand)', () => {
    const result = generateResourceRecommendations(shelters, inventory, reports);
    expect(result.recommendations.length).toBe(1);

    const rec = result.recommendations[0];
    expect(rec.calculationDetails).toBeDefined();
    expect(rec.calculationDetails?.targetInitialDemand).toBe(120);
    expect(rec.calculationDetails?.targetCurrentStock).toBe(20);
    expect(rec.calculationDetails?.initialShortage).toBe(100);
  });

  it('allocates exactly 50 packets (all available surplus) from Riverside Hub', () => {
    const result = generateResourceRecommendations(shelters, inventory, reports);
    const rec = result.recommendations[0];

    expect(rec.quantity).toBe(50);
    expect(rec.sourceShelterId).toBe('shelter-riverside');
    expect(rec.targetShelterId).toBe('shelter-hope-haven');
    expect(rec.calculationDetails?.allocatedFromSurplus).toBe(50);
  });

  it('verifies transferring 50 packets leaves exactly 50 packets shortage at Hope Haven', () => {
    const result = generateResourceRecommendations(shelters, inventory, reports);
    const rec = result.recommendations[0];

    expect(rec.calculationDetails?.remainingShortage).toBe(50);
    expect(rec.calculationDetails?.sourceAvailableBefore).toBe(50);
    expect(rec.calculationDetails?.sourceAvailableAfter).toBe(0);
  });

  it('mandates human approval: recommendation status is proposed and isRecommendation is true', () => {
    const result = generateResourceRecommendations(shelters, inventory, reports);
    const rec = result.recommendations[0];

    expect(rec.status).toBe('proposed');
    expect(rec.isRecommendation).toBe(true);
  });

  it('prevents double allocation when surplus is already allocated', () => {
    // Existing active allocation of 50 packets from Riverside
    const existingAllocations: Allocation[] = [
      {
        id: 'alloc-existing',
        sourceShelterId: 'shelter-riverside',
        sourceShelterName: 'Riverside Relief Logistics Hub (Zone B)',
        targetShelterId: 'shelter-hope-haven',
        targetShelterName: 'Hope Haven Emergency Shelter (Zone A)',
        item: 'food packets',
        category: 'food',
        quantity: 50,
        unit: 'packets',
        urgency: 'critical',
        status: 'approved',
        isRecommendation: false,
        proposedBy: 'Coordinator',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }
    ];

    const result = generateResourceRecommendations(shelters, inventory, reports, existingAllocations);
    // Should not recommend more because all 50 available packets are committed
    expect(result.recommendations.length).toBe(0);
    expect(result.summary.unmetDeficits).toBe(1);
  });

  it('calculates geographic distance correctly using coordinates', () => {
    const dist = calculateDistanceKm(
      shelters[0].location.coordinates,
      shelters[1].location.coordinates
    );
    expect(dist).toBeGreaterThan(0);
    expect(dist).toBeLessThan(20); // ~5-6 km in LA metro coordinates
  });

  it('handles missing coordinates gracefully without throwing', () => {
    const dist = calculateDistanceKm(undefined, undefined);
    expect(dist).toBeNull();
  });
});
