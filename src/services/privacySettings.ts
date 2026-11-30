import { useState, useEffect } from 'react';
import type { AIPrivacyMode, SyncPrivacyMode } from '../types';

export const STORAGE_KEY_AI_PRIVACY = 'aidmesh_ai_privacy_mode';
export const STORAGE_KEY_SYNC_PRIVACY = 'aidmesh_sync_privacy_mode';

export const DEFAULT_AI_PRIVACY_MODE: AIPrivacyMode = 'local_only';
export const DEFAULT_SYNC_PRIVACY_MODE: SyncPrivacyMode = 'privacy_preserving';

export const PRIVACY_CHANGED_EVENT = 'aidmesh_privacy_settings_changed';

/**
 * Retrieves the current AI privacy mode preference from localStorage.
 * Secure-by-default: Always defaults to 'local_only'.
 */
export function getAIPrivacyMode(): AIPrivacyMode {
  if (typeof window === 'undefined' || !window.localStorage) {
    return DEFAULT_AI_PRIVACY_MODE;
  }
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY_AI_PRIVACY);
    if (stored === 'hybrid') {
      return 'hybrid';
    }
    return DEFAULT_AI_PRIVACY_MODE;
  } catch {
    return DEFAULT_AI_PRIVACY_MODE;
  }
}

/**
 * Persists user's explicit AI privacy mode preference.
 * Switching to 'hybrid' must always be an intentional user gesture.
 */
export function setAIPrivacyMode(mode: AIPrivacyMode): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY_AI_PRIVACY, mode);
    window.dispatchEvent(new CustomEvent(PRIVACY_CHANGED_EVENT, { detail: { aiPrivacyMode: mode } }));
  } catch (err) {
    console.warn('[AidMesh Privacy] Failed saving AI privacy mode to storage:', err);
  }
}

/**
 * Retrieves the current report synchronization privacy preference from localStorage.
 * Secure-by-default: Defaults to 'privacy_preserving'.
 */
export function getSyncPrivacyMode(): SyncPrivacyMode {
  if (typeof window === 'undefined' || !window.localStorage) {
    return DEFAULT_SYNC_PRIVACY_MODE;
  }
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY_SYNC_PRIVACY);
    if (stored === 'full') {
      return 'full';
    }
    return DEFAULT_SYNC_PRIVACY_MODE;
  } catch {
    return DEFAULT_SYNC_PRIVACY_MODE;
  }
}

/**
 * Persists user's report synchronization privacy preference.
 */
export function setSyncPrivacyMode(mode: SyncPrivacyMode): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY_SYNC_PRIVACY, mode);
    window.dispatchEvent(new CustomEvent(PRIVACY_CHANGED_EVENT, { detail: { syncPrivacyMode: mode } }));
  } catch (err) {
    console.warn('[AidMesh Privacy] Failed saving sync privacy mode to storage:', err);
  }
}

/**
 * React hook to subscribe to reactive changes in AI privacy mode.
 */
export function useAIPrivacyMode(): [AIPrivacyMode, (mode: AIPrivacyMode) => void] {
  const [mode, setModeState] = useState<AIPrivacyMode>(() => getAIPrivacyMode());

  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY_AI_PRIVACY) {
        setModeState(getAIPrivacyMode());
      }
    };
    const handleCustom = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail && detail.aiPrivacyMode) {
        setModeState(detail.aiPrivacyMode);
      }
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener(PRIVACY_CHANGED_EVENT, handleCustom);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(PRIVACY_CHANGED_EVENT, handleCustom);
    };
  }, []);

  const updateMode = (newMode: AIPrivacyMode) => {
    setAIPrivacyMode(newMode);
    setModeState(newMode);
  };

  return [mode, updateMode];
}
