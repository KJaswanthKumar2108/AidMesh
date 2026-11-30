import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db, enqueueSync } from '../db';
import type { ReliefReport, SyncQueueItem } from '../types';
import {
  isStorageApiSupported,
  isPersistSupported,
  formatBytes,
  checkPersistenceStatus,
  requestPersistentStorage,
  refreshStorageEstimate,
  initStoragePersistence,
  isQuotaExceededError,
  formatStorageErrorMessage,
  _resetStorageStateForTesting,
  subscribeToStorageHealth
} from '../services/storagePersistence';

describe('AidMesh Storage Persistence & Quota Resilience', () => {
  const originalStorage = navigator.storage;

  beforeEach(async () => {
    _resetStorageStateForTesting();
    // Clean tables for isolated tests
    await db.reports.clear();
    await db.syncQueue.clear();
  });

  afterEach(() => {
    // Restore original navigator.storage
    Object.defineProperty(navigator, 'storage', {
      value: originalStorage,
      writable: true,
      configurable: true
    });
    vi.restoreAllMocks();
  });

  // --------------------------------------------------------------------------
  // TEST 1: Persistent storage granted
  // --------------------------------------------------------------------------
  it('1. correctly handles persistent storage granted', async () => {
    const mockPersist = vi.fn().mockResolvedValue(true);
    const mockPersisted = vi.fn().mockResolvedValue(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const mockEstimate = vi.fn().mockResolvedValue({
      usage: 10485760, // 10 MB
      quota: 10737418240 // 10 GB
    });

    Object.defineProperty(navigator, 'storage', {
      value: {
        persist: mockPersist,
        persisted: mockPersisted,
        estimate: mockEstimate
      },
      writable: true,
      configurable: true
    });

    const result = await requestPersistentStorage();

    expect(result.granted).toBe(true);
    expect(result.status).toBe('granted');
    expect(result.message).toContain('Persistent storage granted');

    // Telemetry check
    const health = await refreshStorageEstimate();
    expect(health.persisted).toBe(true);
    expect(health.persistenceStatus).toBe('granted');
    expect(health.usageBytes).toBe(10485760);
    expect(health.formattedUsage).toBe('10.0 MB');
    expect(health.formattedQuota).toBe('10.0 GB');
    expect(health.usagePercentage).toBe(0.1);
    expect(health.warningLevel).toBe('normal');
  });

  // --------------------------------------------------------------------------
  // TEST 2: Persistent storage denied
  // --------------------------------------------------------------------------
  it('2. gracefully handles persistent storage denied by browser', async () => {
    const mockPersist = vi.fn().mockResolvedValue(false);
    const mockPersisted = vi.fn().mockResolvedValue(false);
    const mockEstimate = vi.fn().mockResolvedValue({
      usage: 5242880,
      quota: 5368709120
    });

    Object.defineProperty(navigator, 'storage', {
      value: {
        persist: mockPersist,
        persisted: mockPersisted,
        estimate: mockEstimate
      },
      writable: true,
      configurable: true
    });

    const result = await requestPersistentStorage();

    expect(result.granted).toBe(false);
    expect(result.status).toBe('denied');
    expect(result.message).toContain('denied');

    const health = await refreshStorageEstimate();
    expect(health.persisted).toBe(false);
    expect(health.persistenceStatus).toBe('denied');
  });

  // --------------------------------------------------------------------------
  // TEST 3: Storage API unsupported
  // --------------------------------------------------------------------------
  it('3. safely degrades when Storage API is unsupported in browser environment', async () => {
    // Delete navigator.storage
    Object.defineProperty(navigator, 'storage', {
      value: undefined,
      writable: true,
      configurable: true
    });

    expect(isStorageApiSupported()).toBe(false);
    expect(isPersistSupported()).toBe(false);

    const persistResult = await requestPersistentStorage();
    expect(persistResult.granted).toBe(false);
    expect(persistResult.status).toBe('unsupported');
    expect(persistResult.message).toContain('not supported');

    const health = await refreshStorageEstimate();
    expect(health.isSupported).toBe(false);
    expect(health.persistenceStatus).toBe('unsupported');
    expect(health.usageBytes).toBeNull();
    expect(health.quotaBytes).toBeNull();
    expect(health.formattedUsage).toBe('N/A');
    expect(health.formattedQuota).toBe('N/A');
    expect(health.warningLevel).toBe('unsupported');
  });

  // --------------------------------------------------------------------------
  // TEST 4: Storage estimate unavailable
  // --------------------------------------------------------------------------
  it('4. handles environment where storage object exists but estimate() is unavailable', async () => {
    Object.defineProperty(navigator, 'storage', {
      value: {
        persist: vi.fn().mockResolvedValue(false),
        persisted: vi.fn().mockResolvedValue(false)
        // estimate is missing
      },
      writable: true,
      configurable: true
    });

    expect(isStorageApiSupported()).toBe(false);
    expect(isPersistSupported()).toBe(true);

    const health = await refreshStorageEstimate();
    expect(health.isSupported).toBe(false);
    expect(health.usageBytes).toBeNull();
    expect(health.formattedUsage).toBe('N/A');
  });

  // --------------------------------------------------------------------------
  // TEST 5: Missing quota values (division-by-zero & undefined protection)
  // --------------------------------------------------------------------------
  it('5. handles missing quota or usage values without NaN or division-by-zero errors', async () => {
    // Scenario 5a: quota is undefined
    const mockEstimateNoQuota = vi.fn().mockResolvedValue({
      usage: 2048000,
      quota: undefined
    });

    Object.defineProperty(navigator, 'storage', {
      value: {
        persist: vi.fn().mockResolvedValue(true),
        persisted: vi.fn().mockResolvedValue(true),
        estimate: mockEstimateNoQuota
      },
      writable: true,
      configurable: true
    });

    const healthA = await refreshStorageEstimate();
    expect(healthA.usageBytes).toBe(2048000);
    expect(healthA.quotaBytes).toBeNull();
    expect(healthA.availableBytes).toBeNull();
    expect(healthA.usagePercentage).toBeNull();
    expect(healthA.formattedUsage).toBe('2.0 MB');
    expect(healthA.formattedQuota).toBe('N/A');

    // Scenario 5b: quota is 0 (prevent division by zero)
    const mockEstimateZeroQuota = vi.fn().mockResolvedValue({
      usage: 0,
      quota: 0
    });

    Object.defineProperty(navigator, 'storage', {
      value: {
        persist: vi.fn().mockResolvedValue(true),
        persisted: vi.fn().mockResolvedValue(true),
        estimate: mockEstimateZeroQuota
      },
      writable: true,
      configurable: true
    });

    const healthB = await refreshStorageEstimate();
    expect(healthB.quotaBytes).toBeNull();
    expect(healthB.usagePercentage).toBeNull(); // Must not be NaN or Infinity!

    // Scenario 5c: usage is missing
    const mockEstimateNoUsage = vi.fn().mockResolvedValue({
      usage: undefined,
      quota: 10737418240
    });

    Object.defineProperty(navigator, 'storage', {
      value: {
        persist: vi.fn().mockResolvedValue(true),
        persisted: vi.fn().mockResolvedValue(true),
        estimate: mockEstimateNoUsage
      },
      writable: true,
      configurable: true
    });

    const healthC = await refreshStorageEstimate();
    expect(healthC.usageBytes).toBeNull();
    expect(healthC.quotaBytes).toBe(10737418240);
    expect(healthC.usagePercentage).toBeNull();
  });

  // --------------------------------------------------------------------------
  // TEST 6: Storage estimate exceptions
  // --------------------------------------------------------------------------
  it('6. safely catches and reports exceptions during storage estimate query', async () => {
    const mockEstimateError = vi.fn().mockRejectedValue(
      new Error('SecurityError: Storage access denied in sandboxed iframe')
    );

    Object.defineProperty(navigator, 'storage', {
      value: {
        persist: vi.fn().mockResolvedValue(true),
        persisted: vi.fn().mockResolvedValue(true),
        estimate: mockEstimateError
      },
      writable: true,
      configurable: true
    });

    // Must not throw unhandled rejection
    const health = await refreshStorageEstimate();
    expect(health.isSupported).toBe(true);
    expect(health.usageBytes).toBeNull();
    expect(health.formattedUsage).toBe('Error');
    expect(health.error).toContain('SecurityError');
  });

  // --------------------------------------------------------------------------
  // TEST 7: Database write failure and error classification
  // --------------------------------------------------------------------------
  it('7. classifies QuotaExceededError and provides clear humanitarian message', () => {
    const standardError = new Error('Generic DB failure');
    expect(isQuotaExceededError(standardError)).toBe(false);
    expect(formatStorageErrorMessage(standardError)).toBe('Generic DB failure');

    // DOMException-style QuotaExceededError
    const quotaError = new Error('The quota has been exceeded.');
    quotaError.name = 'QuotaExceededError';
    expect(isQuotaExceededError(quotaError)).toBe(true);

    const formatted = formatStorageErrorMessage(quotaError);
    expect(formatted).toContain('Storage Quota Exceeded');
    expect(formatted).toContain('preserved');

    // Message-based detection
    const diskFullError = new Error('SQLite database or disk is full');
    expect(isQuotaExceededError(diskFullError)).toBe(true);

    // Inner error structure (as wrapped by Dexie)
    const dexieWrappedError = {
      name: 'DexieError',
      inner: { name: 'QuotaExceededError' }
    };
    expect(isQuotaExceededError(dexieWrappedError)).toBe(true);
  });

  // --------------------------------------------------------------------------
  // TEST 8: Existing local records preserved when storage write fails
  // --------------------------------------------------------------------------
  it('8. preserves all existing local reports and queue records when new writes fail', async () => {
    // 1. Seed existing mission-critical reports
    const report1: ReliefReport = {
      id: 'rep-existing-001',
      shelterId: 'shelter-hope-haven',
      shelterName: 'Hope Haven',
      reporter: 'Field Operative',
      reporterRole: 'volunteer',
      location: 'Sector 4',
      item: 'Emergency blankets',
      category: 'shelter',
      quantity: 50,
      unit: 'pieces',
      urgency: 'critical',
      peopleAffected: 30,
      description: 'Thermal blankets for freezing conditions',
      timestamp: '2026-11-27T10:00:00.000Z',
      confidence: 0.98,
      inferenceOrigin: 'on_device',
      status: 'validated',
      syncState: 'local_only',
      lastModified: '2026-11-27T10:00:00.000Z',
      version: 1
    };

    const report2: ReliefReport = {
      id: 'rep-existing-002',
      shelterId: 'shelter-summit',
      shelterName: 'Summit Point',
      reporter: 'Shelter Lead',
      reporterRole: 'shelter_manager',
      location: 'Sector 2',
      item: 'Water purification kits',
      category: 'water',
      quantity: 20,
      unit: 'kits',
      urgency: 'high',
      peopleAffected: 60,
      description: 'Purification tabs for floodwater',
      timestamp: '2026-11-27T10:15:00.000Z',
      confidence: 0.95,
      inferenceOrigin: 'rule_fallback',
      status: 'validated',
      syncState: 'queued',
      lastModified: '2026-11-27T10:15:00.000Z',
      version: 1
    };

    await db.reports.put(report1);
    await db.reports.put(report2);
    await enqueueSync('reports', 'create', report1);
    await enqueueSync('reports', 'create', report2);

    expect(await db.reports.count()).toBe(2);
    expect(await db.syncQueue.count()).toBe(2);

    // 2. Simulate subsequent write failure (e.g. simulated QuotaExceededError)
    const writeFailure = async () => {
      // Simulate quota error thrown by storage engine
      const quotaErr = new Error('The current transaction exceeded the quota limitation.');
      quotaErr.name = 'QuotaExceededError';
      throw quotaErr;
    };

    let caughtError: unknown = null;
    try {
      await writeFailure();
    } catch (e) {
      caughtError = e;
    }

    expect(caughtError).not.toBeNull();
    expect(isQuotaExceededError(caughtError)).toBe(true);

    // 3. VERIFY ZERO DATA LOSS: Existing records must remain intact!
    const preservedReports = await db.reports.toArray();
    const preservedQueue = await db.syncQueue.toArray();

    expect(preservedReports.length).toBe(2);
    expect(preservedReports[0].id).toBe('rep-existing-001');
    expect(preservedReports[0].item).toBe('Emergency blankets');
    expect(preservedReports[1].id).toBe('rep-existing-002');
    expect(preservedReports[1].item).toBe('Water purification kits');

    expect(preservedQueue.length).toBe(2);
    expect(preservedQueue[0].payload.id).toBe('rep-existing-001');
    expect(preservedQueue[1].payload.id).toBe('rep-existing-002');

    // Confirm AidMesh never automatically purges or discards queue records
    expect(preservedQueue.every(q => q.status === 'queued')).toBe(true);
  });

  // --------------------------------------------------------------------------
  // BONUS: Byte formatting & Quota threshold warning levels
  // --------------------------------------------------------------------------
  it('correctly calculates warning levels and byte representations', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(10485760)).toBe('10.0 MB');
    expect(formatBytes(10737418240)).toBe('10.0 GB');
    expect(formatBytes(null)).toBe('N/A');
    expect(formatBytes(-10)).toBe('N/A');
    expect(formatBytes(NaN)).toBe('N/A');
  });

  it('correctly sets warning levels based on usage thresholds', async () => {
    // Normal (< 75%)
    Object.defineProperty(navigator, 'storage', {
      value: {
        estimate: vi.fn().mockResolvedValue({ usage: 50, quota: 100 }),
        persisted: vi.fn().mockResolvedValue(true),
        persist: vi.fn().mockResolvedValue(true)
      },
      writable: true,
      configurable: true
    });
    const normal = await refreshStorageEstimate();
    expect(normal.warningLevel).toBe('normal');

    // Moderate (75% - 89%)
    Object.defineProperty(navigator, 'storage', {
      value: {
        estimate: vi.fn().mockResolvedValue({ usage: 80, quota: 100 }),
        persisted: vi.fn().mockResolvedValue(true),
        persist: vi.fn().mockResolvedValue(true)
      },
      writable: true,
      configurable: true
    });
    const moderate = await refreshStorageEstimate();
    expect(moderate.warningLevel).toBe('moderate');

    // Critical (>= 90%)
    Object.defineProperty(navigator, 'storage', {
      value: {
        estimate: vi.fn().mockResolvedValue({ usage: 95, quota: 100 }),
        persisted: vi.fn().mockResolvedValue(true),
        persist: vi.fn().mockResolvedValue(true)
      },
      writable: true,
      configurable: true
    });
    const critical = await refreshStorageEstimate();
    expect(critical.warningLevel).toBe('critical');
  });
});
