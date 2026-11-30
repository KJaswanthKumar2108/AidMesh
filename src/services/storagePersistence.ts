import { useState, useEffect, useCallback } from 'react';
import type { StorageHealthInfo, PersistenceStatus } from '../types';

/**
 * AidMesh Storage Persistence & Quota Resilience Service
 * 
 * Manages browser persistent storage requests, quota telemetry,
 * eviction resistance, and graceful error handling for offline relief operations.
 */

// Fallback state when Storage API is unsupported or inaccessible
const UNINITIALIZED_HEALTH_INFO: StorageHealthInfo = {
  isSupported: false,
  isPersistSupported: false,
  persisted: false,
  persistenceStatus: 'unsupported',
  usageBytes: null,
  quotaBytes: null,
  availableBytes: null,
  usagePercentage: null,
  formattedUsage: 'N/A',
  formattedQuota: 'N/A',
  formattedAvailable: 'N/A',
  warningLevel: 'unsupported',
  lastChecked: null,
  error: null
};

// Cached singleton state
let cachedHealthInfo: StorageHealthInfo = { ...UNINITIALIZED_HEALTH_INFO };
let hasInitialized = false;
let isInitializing = false;
let mutationDebounceTimer: ReturnType<typeof setTimeout> | null = null;

// Subscribers
type StorageListener = (info: StorageHealthInfo) => void;
const listeners = new Set<StorageListener>();

/**
 * Feature detection: checks if navigator.storage and estimate() are available
 */
export function isStorageApiSupported(): boolean {
  return typeof navigator !== 'undefined' &&
    typeof navigator.storage !== 'undefined' &&
    typeof navigator.storage.estimate === 'function';
}

/**
 * Feature detection: checks if navigator.storage.persist() and persisted() are available
 */
export function isPersistSupported(): boolean {
  return typeof navigator !== 'undefined' &&
    typeof navigator.storage !== 'undefined' &&
    typeof navigator.storage.persist === 'function' &&
    typeof navigator.storage.persisted === 'function';
}

/**
 * Human-readable byte formatting without misleading precision
 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || isNaN(bytes) || bytes < 0) {
    return 'N/A';
  }
  if (bytes === 0) return '0 B';

  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const k = 1024;
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const idx = Math.min(i, units.length - 1);
  const val = bytes / Math.pow(k, idx);

  // Bytes require no decimals; KB/MB/GB use 1 decimal place
  return idx === 0 ? `${bytes} B` : `${val.toFixed(1)} ${units[idx]}`;
}

/**
 * Inspects current persistence status via navigator.storage.persisted()
 */
export async function checkPersistenceStatus(): Promise<boolean> {
  if (!isPersistSupported()) {
    return false;
  }
  try {
    return await navigator.storage.persisted();
  } catch (err) {
    console.warn('[AidMesh Storage] Error checking persisted():', err);
    return false;
  }
}

/**
 * Requests persistent storage from the browser.
 * Safe against rejections, unsupported platforms, and permission denials.
 */
export async function requestPersistentStorage(): Promise<{
  granted: boolean;
  status: PersistenceStatus;
  message: string;
}> {
  if (!isPersistSupported()) {
    return {
      granted: false,
      status: 'unsupported',
      message: 'Storage persistence API is not supported in this browser.'
    };
  }

  try {
    // Check if already persisted first to avoid unnecessary prompts
    const alreadyPersisted = await navigator.storage.persisted();
    if (alreadyPersisted) {
      await refreshStorageEstimate(true, 'granted');
      return {
        granted: true,
        status: 'granted',
        message: 'Persistent storage already active. Data is protected against browser eviction.'
      };
    }

    const granted = await navigator.storage.persist();
    const status: PersistenceStatus = granted ? 'granted' : 'denied';
    await refreshStorageEstimate(granted, status);

    return {
      granted,
      status,
      message: granted
        ? 'Persistent storage granted by browser. Offline disaster records are protected against eviction.'
        : 'Persistent storage request was denied by browser. Records remain in best-effort local storage.'
    };
  } catch (err: any) {
    console.warn('[AidMesh Storage] Exception during navigator.storage.persist():', err);
    await refreshStorageEstimate(false, 'denied', err?.message);
    return {
      granted: false,
      status: 'denied',
      message: `Persistence request failed: ${err?.message || String(err)}`
    };
  }
}

/**
 * Refreshes current storage estimate from navigator.storage.estimate()
 */
export async function refreshStorageEstimate(
  forcedPersisted?: boolean,
  forcedStatus?: PersistenceStatus,
  errorMsg?: string
): Promise<StorageHealthInfo> {
  const supported = isStorageApiSupported();
  const persistSupported = isPersistSupported();

  if (!supported) {
    const info: StorageHealthInfo = {
      ...UNINITIALIZED_HEALTH_INFO,
      isSupported: false,
      isPersistSupported: persistSupported,
      persistenceStatus: 'unsupported',
      warningLevel: 'unsupported',
      lastChecked: Date.now(),
      error: errorMsg || 'Storage API unsupported in this environment'
    };
    notifyListeners(info);
    return info;
  }

  let persisted = forcedPersisted ?? cachedHealthInfo.persisted;
  let persistenceStatus = forcedStatus ?? cachedHealthInfo.persistenceStatus;

  // If persistence hasn't been checked yet, check it now
  if (persistSupported && forcedPersisted === undefined) {
    try {
      persisted = await navigator.storage.persisted();
      persistenceStatus = persisted ? 'granted' : 'denied';
    } catch {
      persisted = false;
      persistenceStatus = 'denied';
    }
  } else if (!persistSupported) {
    persistenceStatus = 'unsupported';
  }

  try {
    const estimate = await navigator.storage.estimate();
    
    // Validate returned numbers against undefined, NaN, and negative values
    const rawUsage = typeof estimate?.usage === 'number' && !isNaN(estimate.usage) && estimate.usage >= 0
      ? estimate.usage
      : null;

    const rawQuota = typeof estimate?.quota === 'number' && !isNaN(estimate.quota) && estimate.quota > 0
      ? estimate.quota
      : null;

    // Available space calculation (prevent negative numbers)
    const availableBytes = rawQuota !== null && rawUsage !== null
      ? Math.max(0, rawQuota - rawUsage)
      : null;

    // Usage percentage with division-by-zero protection
    let usagePercentage: number | null = null;
    if (rawUsage !== null && rawQuota !== null && rawQuota > 0) {
      const pct = (rawUsage / rawQuota) * 100;
      usagePercentage = Math.min(100, Math.max(0, Number(pct.toFixed(1))));
    }

    // Determine warning level
    let warningLevel: StorageHealthInfo['warningLevel'] = 'normal';
    if (usagePercentage !== null) {
      if (usagePercentage >= 90) {
        warningLevel = 'critical';
      } else if (usagePercentage >= 75) {
        warningLevel = 'moderate';
      }
    }

    const info: StorageHealthInfo = {
      isSupported: true,
      isPersistSupported: persistSupported,
      persisted,
      persistenceStatus,
      usageBytes: rawUsage,
      quotaBytes: rawQuota,
      availableBytes,
      usagePercentage,
      formattedUsage: formatBytes(rawUsage),
      formattedQuota: formatBytes(rawQuota),
      formattedAvailable: formatBytes(availableBytes),
      warningLevel,
      lastChecked: Date.now(),
      error: errorMsg || null
    };

    notifyListeners(info);
    return info;
  } catch (err: any) {
    console.warn('[AidMesh Storage] Exception during navigator.storage.estimate():', err);
    const info: StorageHealthInfo = {
      isSupported: true,
      isPersistSupported: persistSupported,
      persisted,
      persistenceStatus,
      usageBytes: null,
      quotaBytes: null,
      availableBytes: null,
      usagePercentage: null,
      formattedUsage: 'Error',
      formattedQuota: 'Error',
      formattedAvailable: 'Error',
      warningLevel: 'normal',
      lastChecked: Date.now(),
      error: `Estimate failed: ${err?.message || String(err)}`
    };
    notifyListeners(info);
    return info;
  }
}

/**
 * Initializes persistent storage safely on application startup.
 * Called once during boot; never blocks application execution or throws.
 */
export async function initStoragePersistence(): Promise<StorageHealthInfo> {
  if (hasInitialized) {
    return cachedHealthInfo;
  }
  if (isInitializing) {
    return cachedHealthInfo;
  }

  isInitializing = true;
  try {
    let persisted = false;
    let persistenceStatus: PersistenceStatus = 'unsupported';

    if (isPersistSupported()) {
      try {
        persisted = await navigator.storage.persisted();
        persistenceStatus = persisted ? 'granted' : 'denied';
      } catch (err) {
        console.warn('[AidMesh Storage] Could not query persisted():', err);
      }

      // If not granted, attempt automatic persistence request once on startup
      if (!persisted) {
        try {
          const granted = await navigator.storage.persist();
          persisted = granted;
          persistenceStatus = granted ? 'granted' : 'denied';
        } catch (err) {
          console.warn('[AidMesh Storage] Automatic persist() request deferred/failed:', err);
        }
      }
    }

    const info = await refreshStorageEstimate(persisted, persistenceStatus);
    hasInitialized = true;
    return info;
  } catch (err: any) {
    console.warn('[AidMesh Storage] Startup storage initialization caught exception:', err);
    hasInitialized = true;
    return cachedHealthInfo;
  } finally {
    isInitializing = false;
  }
}

/**
 * Debounced notification after significant local database mutations
 */
export function notifyStorageMutation(): void {
  if (mutationDebounceTimer) {
    clearTimeout(mutationDebounceTimer);
  }
  mutationDebounceTimer = setTimeout(() => {
    refreshStorageEstimate().catch(() => {});
  }, 1000);
}

/**
 * Error classifier: detects if an error is a Storage Quota Exceeded error
 */
export function isQuotaExceededError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === 'object') {
    const err = error as Record<string, any>;
    if (err.name === 'QuotaExceededError' || err.inner?.name === 'QuotaExceededError') {
      return true;
    }
    if (typeof err.message === 'string') {
      const msg = err.message.toLowerCase();
      return (
        msg.includes('quotaexceeded') ||
        msg.includes('storage quota') ||
        msg.includes('database or disk is full') ||
        msg.includes('exceeded the quota')
      );
    }
  }
  return false;
}

/**
 * Formats storage errors into actionable humanitarian guidance
 */
export function formatStorageErrorMessage(error: unknown): string {
  if (isQuotaExceededError(error)) {
    return 'Storage Quota Exceeded: Browser local storage is full. Existing reports and sync queues have been preserved. Free device disk space or sync records to continue saving.';
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/**
 * Subscribes to storage health updates
 */
export function subscribeToStorageHealth(listener: StorageListener): () => void {
  listeners.add(listener);
  // Send current cached value immediately
  try {
    listener(cachedHealthInfo);
  } catch (e) {
    console.error('[AidMesh Storage] Error invoking initial listener:', e);
  }
  return () => {
    listeners.delete(listener);
  };
}

function notifyListeners(info: StorageHealthInfo) {
  cachedHealthInfo = info;
  listeners.forEach((listener) => {
    try {
      listener(info);
    } catch (err) {
      console.error('[AidMesh Storage] Listener callback error:', err);
    }
  });
}

/**
 * Getter for current cached storage health info
 */
export function getStorageHealth(): StorageHealthInfo {
  return cachedHealthInfo;
}

/**
 * React hook for consuming storage telemetry in UI components
 */
export function useStorageHealth(): {
  storageInfo: StorageHealthInfo;
  isRequesting: boolean;
  refresh: () => Promise<StorageHealthInfo>;
  requestPersistence: () => Promise<{ granted: boolean; status: PersistenceStatus; message: string }>;
} {
  const [storageInfo, setStorageInfo] = useState<StorageHealthInfo>(cachedHealthInfo);
  const [isRequesting, setIsRequesting] = useState<boolean>(false);

  useEffect(() => {
    // Subscribe to state updates
    const unsubscribe = subscribeToStorageHealth(setStorageInfo);

    // Initial check if not yet run
    if (!hasInitialized) {
      initStoragePersistence().catch(console.error);
    }

    // Refresh telemetry every 60 seconds
    const interval = setInterval(() => {
      refreshStorageEstimate().catch(() => {});
    }, 60000);

    return () => {
      unsubscribe();
      clearInterval(interval);
    };
  }, []);

  const refresh = useCallback(async () => {
    return await refreshStorageEstimate();
  }, []);

  const requestPersistence = useCallback(async () => {
    setIsRequesting(true);
    try {
      return await requestPersistentStorage();
    } finally {
      setIsRequesting(false);
    }
  }, []);

  return {
    storageInfo,
    isRequesting,
    refresh,
    requestPersistence
  };
}

/**
 * Reset module state for isolated unit testing
 */
export function _resetStorageStateForTesting(): void {
  cachedHealthInfo = { ...UNINITIALIZED_HEALTH_INFO };
  hasInitialized = false;
  isInitializing = false;
  listeners.clear();
  if (mutationDebounceTimer) {
    clearTimeout(mutationDebounceTimer);
    mutationDebounceTimer = null;
  }
}
