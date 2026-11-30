import React from 'react';
import { useAuth } from '../context/AuthContext';
import { useSync } from '../context/SyncContext';
import type { UserRole } from '../types';
import { 
  Wifi, 
  WifiOff, 
  RefreshCw, 
  Cpu, 
  ShieldCheck, 
  UserCheck, 
  AlertCircle,
  Database,
  RotateCcw
} from 'lucide-react';

interface HeaderProps {
  onOpenAiDiagnostics: () => void;
  onResetDemoData: () => void;
  activeTab: string;
  setActiveTab: (tab: string) => void;
}

export const Header: React.FC<HeaderProps> = ({ 
  onOpenAiDiagnostics, 
  onResetDemoData,
  activeTab, 
  setActiveTab 
}) => {
  const { user, role, switchDemoRole, isDemoMode } = useAuth();
  const { 
    isOnline, 
    isSimulatedOffline, 
    effectiveOnline, 
    queuedCount, 
    failedCount,
    isSyncing, 
    lastSyncTime, 
    syncMode,
    toggleSimulatedOffline, 
    triggerSync,
    retryFailedSync
  } = useSync();

  return (
    <header className="sticky top-0 z-40 bg-white/95 backdrop-blur border-b border-slate-200 shadow-xs">
      {/* Top Banner: Humanitarian Status & Demo Notice */}
      <div className="bg-slate-900 text-slate-200 text-xs px-4 py-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1.5 text-orange-400 font-medium">
            <span className="h-2 w-2 rounded-full bg-orange-500 animate-pulse"></span>
            OPERATION ARID HORIZON 2026
          </span>
          <span className="text-slate-400">|</span>
          <span className="text-slate-300 hidden sm:inline">
            Offline-First Relief Coordination Mesh
          </span>
          {isDemoMode && (
            <span className="bg-amber-500/20 text-amber-300 px-2 py-0.5 rounded text-[11px] font-semibold tracking-wide border border-amber-500/30">
              DEMO MODE (SYNTHETIC JUDGING SCENARIO)
            </span>
          )}
        </div>

        <div className="flex items-center gap-4">
          <button
            onClick={onResetDemoData}
            title="Reset to 120/20 vs 200/50 hackathon demo scenario"
            className="flex items-center gap-1 text-slate-300 hover:text-white transition-colors cursor-pointer text-xs"
          >
            <RotateCcw className="h-3 w-3" />
            <span className="hidden md:inline">Reset Demo Scenario</span>
          </button>

          <button
            onClick={onOpenAiDiagnostics}
            className="flex items-center gap-1.5 bg-slate-800 hover:bg-slate-700 px-2.5 py-1 rounded text-slate-200 text-xs transition border border-slate-700 cursor-pointer"
          >
            <Cpu className="h-3 w-3 text-emerald-400" />
            <span>Hybrid AI Status</span>
          </button>
        </div>
      </div>

      {/* Main Navigation Header */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Brand */}
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-slate-900 flex items-center justify-center shadow-md p-1.5">
              <svg viewBox="0 0 48 48" fill="none" className="h-full w-full">
                <circle cx="24" cy="14" r="5" fill="#F97316"/>
                <circle cx="13" cy="34" r="5" fill="#38BDF8"/>
                <circle cx="35" cy="34" r="5" fill="#10B981"/>
                <path d="M24 19L13 29M24 19L35 29M18 34H30" stroke="#F8FAFC" strokeWidth="3" strokeLinecap="round"/>
                <circle cx="24" cy="27" r="3" fill="#F8FAFC"/>
              </svg>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-bold tracking-tight text-slate-900 leading-tight">
                  AidMesh
                </h1>
                <span className="text-[10px] font-semibold uppercase tracking-wider bg-orange-100 text-orange-800 px-1.5 py-0.5 rounded">
                  v2.6 Hybrid
                </span>
              </div>
              <p className="text-xs text-slate-500 hidden sm:block">
                Intelligence when infrastructure fails
              </p>
            </div>
          </div>

          {/* Operational Controls: Network Simulator & Sync */}
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            {/* Simulated Blackout Toggle */}
            <button
              onClick={toggleSimulatedOffline}
              title={isSimulatedOffline ? "Restore network connectivity" : "Simulate disaster network blackout"}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border transition cursor-pointer ${
                effectiveOnline 
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100' 
                  : 'bg-rose-50 text-rose-800 border-rose-300 hover:bg-rose-100 animate-pulse-subtle'
              }`}
            >
              {effectiveOnline ? (
                <>
                  <Wifi className="h-3.5 w-3.5 text-emerald-600" />
                  <span className="hidden sm:inline">Online</span>
                  <span className="text-[11px] text-emerald-600 ml-1">Simulate Offline</span>
                </>
              ) : (
                <>
                  <WifiOff className="h-3.5 w-3.5 text-rose-600" />
                  <span className="font-bold">Offline Blackout</span>
                  <span className="text-[11px] text-rose-600 ml-1">Reconnect</span>
                </>
              )}
            </button>

            {/* Sync Queue Badge & Trigger */}
            <button
              onClick={() => failedCount > 0 ? retryFailedSync() : triggerSync()}
              disabled={isSyncing || !effectiveOnline}
              title={
                syncMode === 'local_only'
                  ? 'Local Mode: Operations stored in IndexedDB. Live Firebase unconfigured.'
                  : failedCount > 0
                  ? `${failedCount} operations failed. Click to retry sync.`
                  : queuedCount > 0
                  ? `${queuedCount} operations queued for cloud sync.`
                  : 'All records synchronized to Cloud Firestore.'
              }
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border transition cursor-pointer ${
                failedCount > 0
                  ? 'bg-rose-50 text-rose-900 border-rose-300 hover:bg-rose-100'
                  : queuedCount > 0
                  ? 'bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100'
                  : syncMode === 'local_only'
                  ? 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200'
                  : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
              }`}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin text-orange-600' : failedCount > 0 ? 'text-rose-600' : 'text-slate-600'}`} />
              <span>
                {isSyncing 
                  ? 'Syncing...' 
                  : failedCount > 0 
                  ? `${failedCount} Failed (Retry)` 
                  : queuedCount > 0 
                  ? `${queuedCount} Queued` 
                  : syncMode === 'local_only'
                  ? 'Local (IndexedDB)'
                  : 'Cloud Synced'}
              </span>
            </button>

            {/* Role Switcher for Hackathon Judging */}
            <div className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200 shrink-0">
              {(['volunteer', 'shelter_manager', 'coordinator'] as UserRole[]).map((r) => {
                const labels: Record<UserRole, string> = {
                  volunteer: 'Volunteer',
                  shelter_manager: 'Shelter Mgr',
                  coordinator: 'Coordinator'
                };
                const isSelected = role === r;
                return (
                  <button
                    key={r}
                    onClick={() => switchDemoRole(r)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition cursor-pointer ${
                      isSelected
                        ? 'bg-white text-slate-900 shadow-xs font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {labels[r]}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center space-x-1 mt-3 border-t border-slate-100 pt-2 overflow-x-auto">
          {[
            { id: 'dashboard', label: 'Operations Dashboard' },
            { id: 'field_reporting', label: 'Offline Field Reporting' },
            { id: 'coordinator', label: 'Coordinator Control Centre' },
            { id: 'allocations', label: 'Resource Matching & Approvals' },
            { id: 'analytics', label: 'Analytics & Export' }
          ].map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition whitespace-nowrap cursor-pointer ${
                  isActive
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>
    </header>
  );
};
