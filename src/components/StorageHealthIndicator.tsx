import React, { useState } from 'react';
import { useStorageHealth } from '../services/storagePersistence';
import { 
  HardDrive, 
  ShieldCheck, 
  AlertTriangle, 
  RefreshCw, 
  CheckCircle2, 
  Info,
  Database
} from 'lucide-react';

interface StorageHealthIndicatorProps {
  className?: string;
}

export const StorageHealthIndicator: React.FC<StorageHealthIndicatorProps> = ({ className = '' }) => {
  const { storageInfo, isRequesting, refresh, requestPersistence } = useStorageHealth();
  const [feedback, setFeedback] = useState<string | null>(null);

  const handleRequestPersistence = async () => {
    const res = await requestPersistence();
    setFeedback(res.message);
    setTimeout(() => setFeedback(null), 6000);
  };

  const handleManualRefresh = async () => {
    await refresh();
    setFeedback('Storage telemetry refreshed.');
    setTimeout(() => setFeedback(null), 3000);
  };

  // Status badge details
  const getPersistenceBadge = () => {
    if (!storageInfo.isSupported || storageInfo.persistenceStatus === 'unsupported') {
      return {
        label: 'Storage API Unsupported',
        classes: 'bg-slate-100 text-slate-600 border-slate-200',
        icon: <Info className="h-3 w-3" />
      };
    }
    if (storageInfo.persisted || storageInfo.persistenceStatus === 'granted') {
      return {
        label: 'Persistent (Eviction Protected)',
        classes: 'bg-emerald-50 text-emerald-800 border-emerald-200',
        icon: <ShieldCheck className="h-3 w-3 text-emerald-600" />
      };
    }
    return {
      label: 'Best-Effort (Eviction Risk)',
      classes: 'bg-amber-50 text-amber-800 border-amber-300',
      icon: <AlertTriangle className="h-3 w-3 text-amber-600" />
    };
  };

  const badge = getPersistenceBadge();

  return (
    <div className={`bg-white rounded-xl border border-slate-200 shadow-2xs p-4 sm:p-5 ${className}`}>
      {/* Header */}
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <div className="h-8 w-8 rounded-lg bg-slate-100 flex items-center justify-center text-slate-700">
            <HardDrive className="h-4 w-4 text-slate-700" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900 leading-tight">
              Local Storage & Quota Resilience
            </h3>
            <p className="text-[11px] text-slate-500">
              Offline IndexedDB disk allocation & eviction telemetry
            </p>
          </div>
        </div>

        <button
          onClick={handleManualRefresh}
          title="Refresh storage estimate"
          className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md transition cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Persistence Status Badge & Action */}
      <div className="flex flex-wrap items-center justify-between gap-2 py-2 px-3 rounded-lg bg-slate-50 border border-slate-200/80 mb-3">
        <div className="flex items-center gap-1.5">
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold border ${badge.classes}`}>
            {badge.icon}
            <span>{badge.label}</span>
          </span>
        </div>

        {/* Retry / Request button if not granted and supported */}
        {storageInfo.isPersistSupported && !storageInfo.persisted && (
          <button
            onClick={handleRequestPersistence}
            disabled={isRequesting}
            className="text-[11px] font-semibold text-orange-600 hover:text-orange-700 hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-50"
          >
            {isRequesting ? 'Requesting...' : 'Request Protection'}
          </button>
        )}
      </div>

      {/* Feedback Toast if any */}
      {feedback && (
        <div className="text-[11px] p-2 mb-3 bg-slate-800 text-slate-200 rounded-md transition flex items-center justify-between">
          <span>{feedback}</span>
          <button onClick={() => setFeedback(null)} className="text-slate-400 hover:text-white cursor-pointer ml-2">×</button>
        </div>
      )}

      {/* Storage Quota Numbers & Progress Bar */}
      {storageInfo.isSupported ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-600 font-medium">Disk Usage</span>
            <span className="text-slate-900 font-bold">
              {storageInfo.formattedUsage} / {storageInfo.formattedQuota}
              {storageInfo.usagePercentage !== null && (
                <span className="text-slate-500 font-normal ml-1">
                  ({storageInfo.usagePercentage}%)
                </span>
              )}
            </span>
          </div>

          {/* Progress bar */}
          <div className="w-full bg-slate-100 rounded-full h-2 overflow-hidden border border-slate-200/50">
            <div
              className={`h-full transition-all duration-500 ${
                storageInfo.warningLevel === 'critical'
                  ? 'bg-rose-500'
                  : storageInfo.warningLevel === 'moderate'
                  ? 'bg-amber-500'
                  : 'bg-orange-500'
              }`}
              style={{
                width: `${Math.max(2, Math.min(100, storageInfo.usagePercentage ?? 2))}%`
              }}
            />
          </div>

          <div className="flex items-center justify-between text-[11px] text-slate-500 pt-0.5">
            <span>Available: ~{storageInfo.formattedAvailable}</span>
            <span>Zero Auto-Eviction Guarantee</span>
          </div>
        </div>
      ) : (
        <div className="text-[11px] text-slate-500 bg-slate-50 p-2.5 rounded-lg border border-slate-200">
          The <code className="text-slate-700 font-mono">navigator.storage</code> API is unavailable in this environment.
          Local records will persist in standard browser IndexedDB.
        </div>
      )}

      {/* Critical or Moderate Quota Warning Banner */}
      {storageInfo.warningLevel === 'critical' && (
        <div className="mt-3 p-2.5 bg-rose-50 border border-rose-200 rounded-lg text-rose-800 text-[11px] flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <div className="font-bold">Storage Quota Near Limit (≥90%)</div>
            <p className="mt-0.5 text-rose-700">
              Browser storage is almost full. Connect to network to synchronize records or export data. Existing local records remain protected.
            </p>
          </div>
        </div>
      )}

      {/* Reassurance note */}
      <div className="mt-3 pt-2.5 border-t border-slate-100 text-[10px] text-slate-400 flex items-center justify-between">
        <span>Dexie IndexedDB Engine</span>
        <span className="text-slate-500 font-medium">Reports & queues never auto-deleted</span>
      </div>
    </div>
  );
};
