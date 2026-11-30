import { db, recordAuditLog } from './index';
import type { Shelter, InventoryItem, ReliefReport, Allocation } from '../types';

export const SEEDED_SHELTERS: Shelter[] = [
  {
    id: 'shelter-hope-haven',
    name: 'Hope Haven Emergency Shelter (Zone A)',
    location: {
      name: 'North District Community Center, Sector 4',
      zone: 'Zone A - Inundated',
      coordinates: { lat: 34.0522, lng: -118.2437 }
    },
    capacity: 350,
    currentOccupancy: 310,
    contactPerson: 'Marcus Vance',
    contactPhone: '+1 (555) 019-2831',
    status: 'operational',
    lastStatusUpdate: new Date().toISOString(),
    isSeededDemo: true
  },
  {
    id: 'shelter-riverside',
    name: 'Riverside Relief Logistics Hub (Zone B)',
    location: {
      name: 'Riverside Warehouse Complex, Pier 9',
      zone: 'Zone B - Staging Area',
      coordinates: { lat: 34.0833, lng: -118.2917 }
    },
    capacity: 600,
    currentOccupancy: 220,
    contactPerson: 'Elena Rostova',
    contactPhone: '+1 (555) 019-8472',
    status: 'operational',
    lastStatusUpdate: new Date().toISOString(),
    isSeededDemo: true
  },
  {
    id: 'shelter-summit',
    name: 'Summit Point Evacuation Post (Zone C)',
    location: {
      name: 'Highland High Gymnasium, Sector 12',
      zone: 'Zone C - Ridge Access',
      coordinates: { lat: 34.1205, lng: -118.3150 }
    },
    capacity: 180,
    currentOccupancy: 175,
    contactPerson: 'David Chen',
    contactPhone: '+1 (555) 019-4519',
    status: 'at_capacity',
    lastStatusUpdate: new Date().toISOString(),
    isSeededDemo: true
  }
];

export const SEEDED_INVENTORY: InventoryItem[] = [
  // Hope Haven - Has 20 food packets, needs 120 (Shortage = 100)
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
    version: 1,
    isSeededDemo: true
  },
  {
    id: 'inv-hope-water',
    shelterId: 'shelter-hope-haven',
    shelterName: 'Hope Haven Emergency Shelter (Zone A)',
    item: 'water purification kits',
    category: 'water',
    totalQuantity: 40,
    allocatedQuantity: 0,
    availableQuantity: 40,
    reservedQuantity: 10,
    unit: 'kits',
    lastUpdated: new Date().toISOString(),
    version: 1,
    isSeededDemo: true
  },
  {
    id: 'inv-hope-blankets',
    shelterId: 'shelter-hope-haven',
    shelterName: 'Hope Haven Emergency Shelter (Zone A)',
    item: 'emergency blankets',
    category: 'shelter',
    totalQuantity: 15,
    allocatedQuantity: 0,
    availableQuantity: 15,
    reservedQuantity: 0,
    unit: 'units',
    lastUpdated: new Date().toISOString(),
    version: 1,
    isSeededDemo: true
  },

  // Riverside Hub - Has 200 total food packets, 150 reserved for occupants, 50 available for transfer
  {
    id: 'inv-riverside-food',
    shelterId: 'shelter-riverside',
    shelterName: 'Riverside Relief Logistics Hub (Zone B)',
    item: 'food packets',
    category: 'food',
    totalQuantity: 200,
    allocatedQuantity: 0,
    availableQuantity: 50, // 200 total - 150 reserved for hub occupants = 50 transferable surplus
    reservedQuantity: 150,
    unit: 'packets',
    lastUpdated: new Date().toISOString(),
    version: 1,
    isSeededDemo: true
  },
  {
    id: 'inv-riverside-water',
    shelterId: 'shelter-riverside',
    shelterName: 'Riverside Relief Logistics Hub (Zone B)',
    item: 'water purification kits',
    category: 'water',
    totalQuantity: 120,
    allocatedQuantity: 0,
    availableQuantity: 80,
    reservedQuantity: 40,
    unit: 'kits',
    lastUpdated: new Date().toISOString(),
    version: 1,
    isSeededDemo: true
  },
  {
    id: 'inv-riverside-tarps',
    shelterId: 'shelter-riverside',
    shelterName: 'Riverside Relief Logistics Hub (Zone B)',
    item: 'heavy tarpaulins',
    category: 'shelter',
    totalQuantity: 75,
    allocatedQuantity: 0,
    availableQuantity: 60,
    reservedQuantity: 15,
    unit: 'units',
    lastUpdated: new Date().toISOString(),
    version: 1,
    isSeededDemo: true
  },

  // Summit Point - Has 5 water kits, independent medical needs
  {
    id: 'inv-summit-water',
    shelterId: 'shelter-summit',
    shelterName: 'Summit Point Evacuation Post (Zone C)',
    item: 'water purification kits',
    category: 'water',
    totalQuantity: 5,
    allocatedQuantity: 0,
    availableQuantity: 5,
    reservedQuantity: 0,
    unit: 'kits',
    lastUpdated: new Date().toISOString(),
    version: 1,
    isSeededDemo: true
  },
  {
    id: 'inv-summit-medical',
    shelterId: 'shelter-summit',
    shelterName: 'Summit Point Evacuation Post (Zone C)',
    item: 'first aid trauma kits',
    category: 'medical',
    totalQuantity: 12,
    allocatedQuantity: 0,
    availableQuantity: 12,
    reservedQuantity: 2,
    unit: 'kits',
    lastUpdated: new Date().toISOString(),
    version: 1,
    isSeededDemo: true
  }
];

export const SEEDED_REPORTS: ReliefReport[] = [
  // Hope Haven: Needs 120 food packets (20 on hand -> 100 shortage)
  {
    id: 'rep-hope-001',
    shelterId: 'shelter-hope-haven',
    shelterName: 'Hope Haven Emergency Shelter (Zone A)',
    reporter: 'Field Volunteer Sarah Jenkins',
    reporterRole: 'volunteer',
    location: 'North District Community Center, Sector 4',
    item: 'food packets',
    category: 'food',
    quantity: 120,
    unit: 'packets',
    urgency: 'critical',
    peopleAffected: 180,
    description: 'Immediate ration shortage. Bridge road washed out, isolating 180 evacuees including 45 infants. Existing stockpile will exhaust in 4 hours.',
    rawObservation: 'Road access cut off at Sector 4 North bridge. 180 evacuees in gym, need 120 food ration packets ASAP before dinner. We only have 20 left in pantry.',
    timestamp: new Date(Date.now() - 3600000 * 2).toISOString(),
    confidence: 0.96,
    inferenceOrigin: 'on_device',
    inferenceLatencyMs: 340,
    status: 'validated',
    syncState: 'synced',
    syncedAt: new Date(Date.now() - 3600000 * 2).toISOString(),
    lastModified: new Date(Date.now() - 3600000 * 2).toISOString(),
    version: 1,
    isSeededDemo: true
  },
  // Summit Point: Needs 35 water purification kits (5 on hand -> 30 shortage)
  {
    id: 'rep-summit-001',
    shelterId: 'shelter-summit',
    shelterName: 'Summit Point Evacuation Post (Zone C)',
    reporter: 'Dr. Aaron Patel (Medic)',
    reporterRole: 'volunteer',
    location: 'Highland High Gymnasium, Sector 12',
    item: 'water purification kits',
    category: 'water',
    quantity: 35,
    unit: 'kits',
    urgency: 'high',
    peopleAffected: 90,
    description: 'Municipal water pressure failed due to generator flooding. Current water filter cartridges expired.',
    rawObservation: 'Municipal pipes cut off. Need 35 water purification kits immediately for 90 residents here.',
    timestamp: new Date(Date.now() - 3600000 * 3).toISOString(),
    confidence: 0.94,
    inferenceOrigin: 'in_cloud',
    inferenceLatencyMs: 820,
    status: 'validated',
    syncState: 'synced',
    syncedAt: new Date(Date.now() - 3600000 * 3).toISOString(),
    lastModified: new Date(Date.now() - 3600000 * 3).toISOString(),
    version: 1,
    isSeededDemo: true
  },
  // Summit Point: Needs pediatric antibiotics
  {
    id: 'rep-summit-002',
    shelterId: 'shelter-summit',
    shelterName: 'Summit Point Evacuation Post (Zone C)',
    reporter: 'Dr. Aaron Patel (Medic)',
    reporterRole: 'shelter_manager',
    location: 'Highland High Gymnasium, Sector 12',
    item: 'pediatric antibiotics',
    category: 'medical',
    quantity: 25,
    unit: 'boxes',
    urgency: 'critical',
    peopleAffected: 40,
    description: 'Multiple children developing high fever and respiratory distress after storm exposure. Local clinic supplies depleted.',
    rawObservation: 'Critical medical: 25 boxes of pediatric antibiotics needed for respiratory infections among evacuated children.',
    timestamp: new Date(Date.now() - 3600000 * 1).toISOString(),
    confidence: 0.98,
    inferenceOrigin: 'on_device',
    inferenceLatencyMs: 310,
    status: 'validated',
    syncState: 'synced',
    syncedAt: new Date(Date.now() - 3600000 * 1).toISOString(),
    lastModified: new Date(Date.now() - 3600000 * 1).toISOString(),
    version: 1,
    isSeededDemo: true
  }
];

export async function seedInitialDemoData(forceReset = false): Promise<void> {
  const existingShelters = await db.shelters.count();
  if (existingShelters > 0 && !forceReset) {
    return;
  }

  await db.transaction('rw', [db.shelters, db.inventory, db.reports, db.allocations, db.auditLogs], async () => {
    if (forceReset) {
      await db.shelters.clear();
      await db.inventory.clear();
      await db.reports.clear();
      await db.allocations.clear();
      await db.auditLogs.clear();
    }

    await db.shelters.bulkPut(SEEDED_SHELTERS);
    await db.inventory.bulkPut(SEEDED_INVENTORY);
    await db.reports.bulkPut(SEEDED_REPORTS);

    await recordAuditLog(
      { id: 'system-init', name: 'AidMesh Genesis Engine', role: 'coordinator' },
      'demo_reset',
      'system',
      'all',
      { reason: forceReset ? 'Manual reset of demo scenario' : 'Initial database seeding' }
    );
  });
}
