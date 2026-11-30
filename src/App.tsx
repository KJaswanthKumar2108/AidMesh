import React, { useState, useEffect } from 'react';
import { AuthProvider } from './context/AuthContext';
import { SyncProvider } from './context/SyncContext';
import { Header } from './components/Header';
import { Dashboard } from './components/Dashboard';
import { FieldReporting } from './components/FieldReporting';
import { CoordinatorCenter } from './components/CoordinatorCenter';
import { AllocationHub } from './components/AllocationHub';
import { AnalyticsReports } from './components/AnalyticsReports';
import { DeviceModelModal } from './components/DeviceModelModal';
import { seedInitialDemoData } from './db/seedData';
import { initializeFirebaseServices } from './lib/firebase';
import { initStoragePersistence } from './services/storagePersistence';

export const AppContent: React.FC = () => {
  const [activeTab, setActiveTab] = useState<string>('dashboard');
  const [isAiModalOpen, setIsAiModalOpen] = useState<boolean>(false);
  const [resetNotice, setResetNotice] = useState<string | null>(null);

  useEffect(() => {
    // Seed initial demo data in IndexedDB
    seedInitialDemoData().catch(err => {
      console.warn('[AidMesh] Failed seeding demo data:', err);
    });
    // Initialize persistent storage request and quota resilience telemetry
    initStoragePersistence().catch(err => {
      console.warn('[AidMesh] Failed initializing storage persistence:', err);
    });
    // Initialize Firebase services if configured
    initializeFirebaseServices();
  }, []);

  const handleResetDemoData = async () => {
    await seedInitialDemoData(true);
    setResetNotice('Demo scenario reset to baseline (Hope Haven: 120 food packets needed / 20 available; Riverside: 50 transferable surplus).');
    setTimeout(() => setResetNotice(null), 5000);
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <Header
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        onOpenAiDiagnostics={() => setIsAiModalOpen(true)}
        onResetDemoData={handleResetDemoData}
      />

      {resetNotice && (
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mt-4 w-full">
          <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs p-3 rounded-lg flex items-center justify-between">
            <span>{resetNotice}</span>
            <button onClick={() => setResetNotice(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer">×</button>
          </div>
        </div>
      )}

      <main className="flex-1 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 w-full">
        {activeTab === 'dashboard' && <Dashboard onNavigate={setActiveTab} />}
        {activeTab === 'field_reporting' && <FieldReporting />}
        {activeTab === 'coordinator' && <CoordinatorCenter onNavigateToAllocations={() => setActiveTab('allocations')} />}
        {activeTab === 'allocations' && <AllocationHub />}
        {activeTab === 'analytics' && <AnalyticsReports />}
      </main>

      {/* Accessible Humanitarian Footer */}
      <footer className="bg-white border-t border-slate-200 py-6 text-xs text-slate-500 mt-auto">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <span className="font-bold text-slate-900">AidMesh</span>
            <span>•</span>
            <span>Google #BuildHybridAI 2026 Hackathon</span>
            <span>•</span>
            <span className="text-slate-400">Offline-First Relief Coordination</span>
          </div>

          <div className="flex items-center gap-4 text-slate-400 text-[11px]">
            <span>Firebase AI Logic Web SDK (PREFER_ON_DEVICE)</span>
            <span>•</span>
            <span>Dexie IndexedDB Engine</span>
            <span>•</span>
            <span className="text-slate-500 font-medium">Human Authorization Mandatory</span>
          </div>
        </div>
      </footer>

      <DeviceModelModal
        isOpen={isAiModalOpen}
        onClose={() => setIsAiModalOpen(false)}
      />
    </div>
  );
};

export default function App() {
  return (
    <AuthProvider>
      <SyncProvider>
        <AppContent />
      </SyncProvider>
    </AuthProvider>
  );
}
