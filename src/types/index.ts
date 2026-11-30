export type UserRole = 'volunteer' | 'shelter_manager' | 'coordinator';

export interface UserProfile {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  shelterId?: string;
  shelterName?: string;
  isDemo?: boolean;
}

export type ItemCategory = 
  | 'food' 
  | 'water' 
  | 'medical' 
  | 'shelter' 
  | 'sanitation' 
  | 'power' 
  | 'logistics';

export type UrgencyLevel = 'critical' | 'high' | 'medium' | 'low';

export type ReportStatus = 
  | 'draft' 
  | 'pending_sync' 
  | 'synced' 
  | 'validated' 
  | 'triaged' 
  | 'allocated' 
  | 'resolved';

export type SyncState = 'local_only' | 'queued' | 'pending' | 'syncing' | 'synced' | 'failed' | 'conflict';

export type InferenceOrigin = 'on_device' | 'in_cloud' | 'rule_fallback' | 'manual';

export type AIPrivacyMode = 'local_only' | 'hybrid';
export type SyncPrivacyMode = 'privacy_preserving' | 'full';

export interface ShelterLocation {
  name: string;
  zone?: string;
  coordinates?: {
    lat: number;
    lng: number;
  };
}

export interface Shelter {
  id: string;
  name: string;
  location: ShelterLocation;
  capacity: number;
  currentOccupancy: number;
  contactPerson: string;
  contactPhone: string;
  status: 'operational' | 'at_capacity' | 'isolated' | 'evacuating';
  lastStatusUpdate: string;
  isSeededDemo?: boolean;
}

export interface ReliefReport {
  id: string;
  shelterId: string;
  shelterName: string;
  reporter: string;
  reporterRole: UserRole;
  location: string;
  item: string;
  category: ItemCategory;
  quantity: number | null;
  unit: string;
  urgency: UrgencyLevel;
  peopleAffected: number | null;
  description: string;
  rawObservation?: string;
  timestamp: string;
  confidence: number;
  inferenceOrigin: InferenceOrigin;
  inferenceLatencyMs?: number;
  status: ReportStatus;
  syncState: SyncState;
  syncError?: string;
  syncedAt?: string;
  lastModified: string;
  version: number;
  isSeededDemo?: boolean;
  needsClarification?: boolean;
  missingFields?: string[];
  clarificationPrompt?: string | null;
  syncPrivacyMode?: SyncPrivacyMode;
  isDescriptionSafeToShare?: boolean;
}

export interface InventoryItem {
  id: string;
  shelterId: string;
  shelterName: string;
  item: string;
  category: ItemCategory;
  totalQuantity: number;
  allocatedQuantity: number;
  availableQuantity: number; // totalQuantity - allocatedQuantity
  reservedQuantity: number;
  unit: string;
  isDamaged?: boolean;
  expirationDate?: string;
  lastUpdated: string;
  version: number;
  isSeededDemo?: boolean;
}

export type AllocationStatus = 
  | 'proposed' 
  | 'approved' 
  | 'rejected' 
  | 'dispatched' 
  | 'received' 
  | 'cancelled';

export interface Allocation {
  id: string;
  sourceShelterId: string;
  sourceShelterName: string;
  targetShelterId: string;
  targetShelterName: string;
  reportId?: string;
  item: string;
  category: ItemCategory;
  quantity: number;
  unit: string;
  urgency: UrgencyLevel;
  status: AllocationStatus;
  isRecommendation: boolean; // Must be false once coordinator confirms
  recommendationReason?: string;
  calculationDetails?: {
    targetInitialDemand: number;
    targetCurrentStock: number;
    initialShortage: number;
    allocatedFromSurplus: number;
    remainingShortage: number;
    sourceAvailableBefore: number;
    sourceAvailableAfter: number;
  };
  proposedBy: string;
  approvedBy?: string;
  dispatchedBy?: string;
  receivedBy?: string;
  operationId?: string;
  syncState?: SyncState;
  notes?: string;
  createdAt: string;
  updatedAt: string;
  isSeededDemo?: boolean;
}

export interface AuditLogEvent {
  id: string;
  timestamp: string;
  actorId: string;
  actorName: string;
  actorRole: UserRole;
  action: 
    | 'report_created' 
    | 'report_updated'
    | 'report_extracted'
    | 'report_synced' 
    | 'allocation_proposed' 
    | 'allocation_approved' 
    | 'allocation_rejected' 
    | 'allocation_cancelled'
    | 'allocation_dispatched' 
    | 'allocation_received' 
    | 'inventory_updated'
    | 'inventory_adjusted'
    | 'demo_reset';
  targetType: 'report' | 'allocation' | 'inventory' | 'shelter' | 'system';
  targetId: string;
  details: Record<string, unknown>;
  storageTier?: 'local_indexeddb' | 'cloud_firestore';
  remoteSynced?: boolean;
  remoteSyncedAt?: string;
}

export interface SyncQueueItem {
  id: string;
  idempotencyKey: string;
  action: 'create' | 'update' | 'delete';
  collection: 'reports' | 'inventory' | 'allocations' | 'audit_events';
  payload: any;
  timestamp: number;
  retryCount: number;
  status: 'queued' | 'syncing' | 'synced' | 'failed' | 'local_only' | 'conflict';
  error?: string;
  version?: number;
}

export interface ExtractedReportJSON {
  item: string;
  category: ItemCategory;
  quantity: number | null;
  unit: string;
  urgency: UrgencyLevel;
  peopleAffected: number | null;
  shelter?: string;
  location?: string;
  notes?: string;
  confidence: number;
  needsClarification: boolean;
  missingFields: string[];
  clarificationPrompt: string | null;
}

export interface DeviceModelCapability {
  available: boolean;
  status: 'readily' | 'after-download' | 'no' | 'unsupported_browser' | 'downloading';
  downloadProgress?: number;
  message: string;
}

export type PersistenceStatus = 'granted' | 'denied' | 'unsupported' | 'checking';

export interface StorageHealthInfo {
  isSupported: boolean;
  isPersistSupported: boolean;
  persisted: boolean;
  persistenceStatus: PersistenceStatus;
  usageBytes: number | null;
  quotaBytes: number | null;
  availableBytes: number | null;
  usagePercentage: number | null;
  formattedUsage: string;
  formattedQuota: string;
  formattedAvailable: string;
  warningLevel: 'normal' | 'moderate' | 'critical' | 'unsupported';
  lastChecked: number | null;
  error?: string | null;
}

export { isStrictPositiveQuantity, isNonNegativeQuantity } from '../lib/validation';

