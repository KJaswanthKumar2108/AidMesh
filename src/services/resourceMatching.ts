import type { 
  Shelter, 
  InventoryItem, 
  ReliefReport, 
  Allocation, 
  UrgencyLevel 
} from '../types';
import { isStrictPositiveQuantity } from '../lib/validation';
import { areUnitsCompatible, areUnitsEquivalent, normalizeUnit } from '../lib/unitNormalization';

export interface MatchingResult {
  recommendations: Allocation[];
  summary: {
    totalShortagesFound: number;
    matchableRequests: number;
    unmetDeficits: number;
    totalUnitsRecommended: number;
  };
}

/**
 * Calculate geographical distance in kilometers if reliable coordinates exist
 */
export function calculateDistanceKm(
  coord1?: { lat: number; lng: number }, 
  coord2?: { lat: number; lng: number }
): number | null {
  if (!coord1 || !coord2 || typeof coord1.lat !== 'number' || typeof coord2.lat !== 'number') {
    return null;
  }
  const R = 6371; // Radius of the Earth in km
  const dLat = (coord2.lat - coord1.lat) * (Math.PI / 180);
  const dLng = (coord2.lng - coord1.lng) * (Math.PI / 180);
  const a = 
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(coord1.lat * (Math.PI / 180)) * Math.cos(coord2.lat * (Math.PI / 180)) * 
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
}

const URGENCY_WEIGHTS: Record<UrgencyLevel, number> = {
  critical: 100,
  high: 75,
  medium: 50,
  low: 25
};

/**
 * Normalize an item name for consistent matching:
 * trims, lowercases, and condenses multiple spaces.
 */
export function normalizeItemName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Filter out damaged or expired inventory items.
 */
export function isEligibleInventory(item: InventoryItem, now: Date = new Date()): boolean {
  if (item.isDamaged === true) {
    return false;
  }
  if (item.expirationDate) {
    const exp = new Date(item.expirationDate);
    if (!isNaN(exp.getTime()) && exp.getTime() < now.getTime()) {
      return false;
    }
  }
  return true;
}

/**
 * Deduplicate reports by shelter, item name, and report submitter/timestamp
 * to prevent duplicate identical volunteer submissions within a short window (e.g. 10 minutes)
 * from artificially inflating humanitarian demand.
 */
export function deduplicateReports(reports: ReliefReport[], windowMs: number = 10 * 60 * 1000): ReliefReport[] {
  const deduped: ReliefReport[] = [];
  
  for (const report of reports) {
    const normItem = normalizeItemName(report.item);
    const reportTime = new Date(report.timestamp).getTime();

    const isDuplicate = deduped.some(existing => {
      if (existing.shelterId !== report.shelterId) return false;
      if (normalizeItemName(existing.item) !== normItem) return false;
      if (existing.reporter !== report.reporter && existing.reporterRole !== report.reporterRole) return false;
      
      const existingTime = new Date(existing.timestamp).getTime();
      const timeDiff = Math.abs(reportTime - existingTime);
      return timeDiff < windowMs && existing.quantity === report.quantity;
    });

    if (!isDuplicate) {
      deduped.push(report);
    }
  }

  return deduped;
}

/**
 * Intelligent deterministic resource matching engine:
 * Compares supply against demand, ranks transfers, prevents overselling,
 * computes exact deficit remainders, respects unit compatibility,
 * filters damaged/expired stock, and mandates human coordinator approval.
 */
export function generateResourceRecommendations(
  shelters: Shelter[],
  inventory: InventoryItem[],
  reports: ReliefReport[],
  existingAllocations: Allocation[] = []
): MatchingResult {
  const now = new Date();

  // Filter out damaged or expired inventory items before simulation
  const eligibleInventory = inventory.filter(inv => isEligibleInventory(inv, now));

  // Track temporary reserved allocations in memory during matching to prevent double-allocating
  const simulatedAvailable = new Map<string, number>();
  for (const inv of eligibleInventory) {
    const normInvItem = normalizeItemName(inv.item);
    const activeAllocationsForInv = existingAllocations.filter(
      a => a.sourceShelterId === inv.shelterId && 
           normalizeItemName(a.item) === normInvItem && 
           (a.status === 'proposed' || a.status === 'approved')
    );
    const totalCommitted = activeAllocationsForInv.reduce(
      (sum, a) => sum + (isStrictPositiveQuantity(a.quantity) ? a.quantity : 0), 
      0
    );
    // If inventory already recorded allocatedQuantity, do not double-deduct approved allocations
    const alreadyDeductedInInv = inv.allocatedQuantity || 0;
    const additionalDeduction = Math.max(0, totalCommitted - alreadyDeductedInInv);
    
    simulatedAvailable.set(inv.id, Math.max(0, inv.availableQuantity - additionalDeduction));
  }

  const recommendations: Allocation[] = [];
  let totalShortagesFound = 0;
  let matchableRequests = 0;
  let unmetDeficits = 0;
  let totalUnitsRecommended = 0;

  // Filter valid demands
  // Safety Rule (Phase 2B.1 & 2B.1.2): Unresolved reports, clarification requests, and non-finite quantities must NEVER enter allocation calculations.
  const validReports = reports.filter(r => 
    (r.status === 'validated' || r.status === 'synced') &&
    !r.needsClarification &&
    isStrictPositiveQuantity(r.quantity)
  );

  // Apply explainable conservative deduplication
  const demandReports = deduplicateReports(validReports);

  // Sort demands by urgency (critical first)
  const sortedDemands = [...demandReports].sort((a, b) => {
    return (URGENCY_WEIGHTS[b.urgency] || 0) - (URGENCY_WEIGHTS[a.urgency] || 0);
  });

  const shelterMap = new Map(shelters.map(s => [s.id, s]));

  for (const report of sortedDemands) {
    if (report.needsClarification || !isStrictPositiveQuantity(report.quantity)) {
      continue;
    }
    const targetShelter = shelterMap.get(report.shelterId);
    if (!targetShelter) continue;

    const normReportItem = normalizeItemName(report.item);

    // Find on-hand inventory at this target shelter (must be unit compatible)
    const targetInv = eligibleInventory.find(
      i => i.shelterId === report.shelterId && 
           normalizeItemName(i.item) === normReportItem &&
           areUnitsCompatible(i.unit, report.unit)
    );

    const onHandQuantity = targetInv && isStrictPositiveQuantity(targetInv.availableQuantity) ? targetInv.availableQuantity : 0;

    // Deduct active inbound allocations to avoid double-recommending for an already covered need
    const inboundAllocations = existingAllocations.filter(
      a => a.targetShelterId === report.shelterId && 
           normalizeItemName(a.item) === normReportItem && 
           areUnitsCompatible(a.unit, report.unit) &&
           (a.status === 'proposed' || a.status === 'approved' || a.status === 'dispatched')
    );
    const inboundTotal = inboundAllocations.reduce((sum, a) => sum + (isStrictPositiveQuantity(a.quantity) ? a.quantity : 0), 0);

    const initialShortage = Math.max(0, report.quantity - onHandQuantity - inboundTotal);

    if (initialShortage <= 0) {
      // Need is already satisfied on-site or covered by incoming transfers
      continue;
    }

    totalShortagesFound++;

    // Search for potential source shelters with available surplus AND compatible unit
    const potentialSources = eligibleInventory.filter(inv => {
      if (inv.shelterId === report.shelterId) return false; // Cannot transfer to itself
      if (normalizeItemName(inv.item) !== normReportItem) return false;
      if (!areUnitsCompatible(inv.unit, report.unit)) return false; // Strictly reject incompatible measurement dimensions
      const currentAvail = simulatedAvailable.get(inv.id) || 0;
      return currentAvail > 0;
    });

    if (potentialSources.length === 0) {
      unmetDeficits++;
      continue;
    }

    // Rank source options by available surplus and geographical proximity
    const rankedSources = potentialSources.map(sourceInv => {
      const sourceShelter = shelterMap.get(sourceInv.shelterId);
      const distance = calculateDistanceKm(
        targetShelter.location.coordinates, 
        sourceShelter?.location.coordinates
      );
      const avail = simulatedAvailable.get(sourceInv.id) || 0;

      // Higher score is better
      let score = avail * 2;
      if (distance !== null) {
        score -= distance * 1.5; // Closer shelters preferred
      }
      return {
        sourceInv,
        sourceShelter,
        distance,
        avail,
        score
      };
    }).sort((a, b) => b.score - a.score);

    const bestSource = rankedSources[0];
    if (!bestSource || bestSource.avail <= 0) {
      unmetDeficits++;
      continue;
    }

    // Allocate up to the available transferable surplus (or needed shortage, whichever is smaller)
    const transferQty = Math.min(initialShortage, bestSource.avail);
    const remainingShortage = initialShortage - transferQty;
    const sourceAvailBefore = bestSource.avail;
    const sourceAvailAfter = sourceAvailBefore - transferQty;

    // Deduct from simulated availability
    simulatedAvailable.set(bestSource.sourceInv.id, sourceAvailAfter);

    matchableRequests++;
    totalUnitsRecommended += transferQty;

    const recommendation: Allocation = {
      id: `alloc-rec-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      sourceShelterId: bestSource.sourceInv.shelterId,
      sourceShelterName: bestSource.sourceInv.shelterName,
      targetShelterId: report.shelterId,
      targetShelterName: report.shelterName,
      reportId: report.id,
      item: report.item,
      category: report.category,
      quantity: transferQty,
      unit: report.unit,
      urgency: report.urgency,
      status: 'proposed',
      isRecommendation: true,
      recommendationReason: `Optimal match from ${bestSource.sourceInv.shelterName} (${bestSource.avail} ${report.unit} surplus available${bestSource.distance !== null ? `, ${bestSource.distance} km away` : ''}). Covers ${transferQty} of ${initialShortage} needed units.`,
      calculationDetails: {
        targetInitialDemand: report.quantity,
        targetCurrentStock: onHandQuantity,
        initialShortage,
        allocatedFromSurplus: transferQty,
        remainingShortage,
        sourceAvailableBefore: sourceAvailBefore,
        sourceAvailableAfter: sourceAvailAfter
      },
      proposedBy: 'AidMesh Resource Optimization Engine',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      notes: `CRITICAL: Human Coordinator approval mandatory before physical transport. Transfer of ${transferQty} ${report.unit} leaves ${remainingShortage} ${report.unit} shortage still outstanding at ${report.shelterName}.`
    };

    recommendations.push(recommendation);
  }

  return {
    recommendations,
    summary: {
      totalShortagesFound,
      matchableRequests,
      unmetDeficits,
      totalUnitsRecommended
    }
  };
}
