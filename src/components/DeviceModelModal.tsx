import React, { useState, useEffect } from 'react';
import { 
  checkDeviceModelCapability, 
  initializeOnDeviceModel 
} from '../services/aiExtraction';
import { getFirebaseConfigStatus } from '../lib/firebase';
import type { DeviceModelCapability } from '../types';
import { 
  Cpu, 
  CheckCircle2, 
  AlertTriangle, 
  X, 
  Download, 
  ExternalLink, 
  ShieldCheck, 
  Cloud,
  Terminal,
  Settings
} from 'lucide-react';

interface DeviceModelModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const DeviceModelModal: React.FC<DeviceModelModalProps> = ({ isOpen, onClose }) => {
  const [capability, setCapability] = useState<DeviceModelCapability | null>(null);
  const [isInitializing, setIsInitializing] = useState<boolean>(false);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const firebaseStatus = getFirebaseConfigStatus();

  useEffect(() => {
    if (isOpen) {
      checkDeviceModelCapability().then(setCapability);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleInitialize = async () => {
    setIsInitializing(true);
    setFeedback(null);
    setDownloadProgress(0);

    try {
      const res = await initializeOnDeviceModel((percent) => {
        setDownloadProgress(percent);
      });
      setFeedback(res.message);
      // Recheck capability
      const cap = await checkDeviceModelCapability();
      setCapability(cap);
    } catch (err: any) {
      setFeedback(`Initialization error: ${err.message}`);
    } finally {
      setIsInitializing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-slate-200">
        {/* Header */}
        <div className="p-5 border-b border-slate-100 flex items-center justify-between sticky top-0 bg-white/95 backdrop-blur z-10">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-slate-900 text-white">
              <Cpu className="h-5 w-5 text-emerald-400" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Firebase AI Logic Hybrid Inference Diagnostics
              </h3>
              <p className="text-xs text-slate-500">
                Official Firebase Web SDK v12.5.0+ with PREFER_ON_DEVICE
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-6 space-y-6">
          {/* Real-time Hardware & Model Status */}
          <div className="bg-slate-50 rounded-xl p-4 border border-slate-200 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
                On-Device Gemini Nano Status
              </span>
              {capability && (
                <span className={`text-[11px] font-bold px-2 py-0.5 rounded capitalize ${
                  capability.status === 'readily' ? 'bg-emerald-100 text-emerald-800' :
                  capability.status === 'after-download' ? 'bg-amber-100 text-amber-800' :
                  'bg-rose-100 text-rose-800'
                }`}>
                  {capability.status.replace('-', ' ')}
                </span>
              )}
            </div>

            <p className="text-xs text-slate-600">
              {capability?.message || 'Inspecting browser Prompt API availability...'}
            </p>

            {downloadProgress !== null && isInitializing && (
              <div className="space-y-1 pt-2">
                <div className="flex items-center justify-between text-xs font-mono text-slate-700">
                  <span>Downloading Model Weights:</span>
                  <span>{downloadProgress}%</span>
                </div>
                <div className="w-full bg-slate-200 rounded-full h-2">
                  <div
                    className="bg-emerald-500 h-2 rounded-full transition-all duration-300"
                    style={{ width: `${downloadProgress}%` }}
                  />
                </div>
              </div>
            )}

            <button
              onClick={handleInitialize}
              disabled={isInitializing}
              className="bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs px-4 py-2 rounded-lg flex items-center gap-2 transition cursor-pointer disabled:opacity-50"
            >
              <Download className={`h-3.5 w-3.5 ${isInitializing ? 'animate-bounce' : ''}`} />
              <span>{isInitializing ? 'Initializing Model...' : 'Initialize Device Model (initializeDeviceModel)'}</span>
            </button>

            {feedback && (
              <div className="text-xs text-slate-700 bg-white p-2.5 rounded border border-slate-200 mt-2">
                {feedback}
              </div>
            )}
          </div>

          {/* Firebase Backend & Cloud AI Status */}
          <div className="bg-slate-50 rounded-xl p-4 border border-slate-200 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
                Firebase Cloud AI &amp; Firestore Status
              </span>
              <span className={`text-[11px] font-bold px-2 py-0.5 rounded ${
                firebaseStatus.isConfigured ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'
              }`}>
                {firebaseStatus.isConfigured ? 'Live Firebase Backend' : 'Demo & Offline-First Active'}
              </span>
            </div>

            <p className="text-xs text-slate-600">
              {firebaseStatus.isConfigured
                ? `Connected to project: ${firebaseStatus.projectId}. Gemini Developer API provider active for cloud intelligence.`
                : 'Running in competition demo mode. All data is persisted in IndexedDB with zero data loss. To connect your live Firebase project, set VITE_FIREBASE_PROJECT_ID and VITE_FIREBASE_API_KEY in .env.local.'}
            </p>
          </div>

          {/* Chrome Setup Guide */}
          <div className="space-y-3">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
              <Terminal className="h-4 w-4 text-orange-500" />
              <span>Chrome Desktop 139+ On-Device Setup Instructions</span>
            </h4>

            <div className="text-xs text-slate-600 space-y-2 bg-slate-50 p-3.5 rounded-lg border border-slate-200">
              <div className="flex items-start gap-2">
                <span className="font-bold text-slate-900">1.</span>
                <span>
                  Launch Google Chrome Desktop (version 139 or later).
                </span>
              </div>
              <div className="flex items-start gap-2">
                <span className="font-bold text-slate-900">2.</span>
                <span>
                  Navigate to <code className="bg-slate-200 px-1 py-0.5 rounded font-mono text-[11px]">chrome://flags/#prompt-api-for-gemini-nano</code> and set to <strong>Enabled</strong>.
                </span>
              </div>
              <div className="flex items-start gap-2">
                <span className="font-bold text-slate-900">3.</span>
                <span>
                  Navigate to <code className="bg-slate-200 px-1 py-0.5 rounded font-mono text-[11px]">chrome://flags/#optimization-guide-on-device-model</code> and select <strong>Enabled BypassPerfRequirement</strong>.
                </span>
              </div>
              <div className="flex items-start gap-2">
                <span className="font-bold text-slate-900">4.</span>
                <span>
                  Relaunch Chrome. Open <code className="bg-slate-200 px-1 py-0.5 rounded font-mono text-[11px]">chrome://components</code>, find <strong>Optimization Guide On Device Model</strong>, and click <strong>Check for update</strong>.
                </span>
              </div>
              <div className="flex items-start gap-2">
                <span className="font-bold text-slate-900">5.</span>
                <span>
                  Return to AidMesh and click <strong>Initialize Device Model</strong> above.
                </span>
              </div>
            </div>
          </div>

          {/* Architecture Transparency Note */}
          <div className="text-[11px] text-slate-500 border-t border-slate-100 pt-3">
            <strong>Honesty Guarantee:</strong> If the Chrome Prompt API is not active in the current session,
            AidMesh transparently uses the deterministic offline parser and labels the report <code className="font-mono text-[10px]">rule_fallback</code>.
            It never falsely claims on-device inference occurred.
          </div>
        </div>
      </div>
    </div>
  );
};
