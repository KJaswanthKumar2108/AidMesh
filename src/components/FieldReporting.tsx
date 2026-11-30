import React, { useState } from 'react';
import { db, enqueueSync, recordAuditLog } from '../db';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth } from '../context/AuthContext';
import { useSync } from '../context/SyncContext';
import { 
  extractReportFromObservation 
} from '../services/aiExtraction';
import { 
  saveReportDraft, 
  isReportEligibleForEdit 
} from '../services/reportDrafts';
import { 
  notifyStorageMutation, 
  isQuotaExceededError, 
  formatStorageErrorMessage 
} from '../services/storagePersistence';
import { isStrictPositiveQuantity } from '../lib/validation';
import type { 
  ReliefReport, 
  ItemCategory, 
  UrgencyLevel, 
  InferenceOrigin,
  ExtractedReportJSON,
  AIPrivacyMode
} from '../types';
import { useAIPrivacyMode, getSyncPrivacyMode } from '../services/privacySettings';
import { 
  Sparkles, 
  Send, 
  CheckCircle2, 
  AlertTriangle, 
  WifiOff, 
  Cpu, 
  Cloud, 
  Layers, 
  Clock, 
  Edit3, 
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Lock,
  Globe
} from 'lucide-react';

export const FieldReporting: React.FC = () => {
  const { user } = useAuth();
  const { effectiveOnline, syncMode, triggerSync } = useSync();

  const shelters = useLiveQuery(() => db.shelters.toArray(), []) || [];
  const rawReports = useLiveQuery(() => db.reports.toArray(), []) || [];
  const reports = [...rawReports].sort((a, b) => 
    new Date(b.lastModified).getTime() - new Date(a.lastModified).getTime()
  );

  // AI Privacy Mode state (Default: 'local_only')
  const [aiPrivacyMode, setAIPrivacyMode] = useAIPrivacyMode();
  const [showHybridConfirmModal, setShowHybridConfirmModal] = useState<boolean>(false);
  const [isDescriptionSafeToShare, setIsDescriptionSafeToShare] = useState<boolean>(false);

  // Plain-text input state
  const [observationText, setObservationText] = useState<string>('');
  const [isExtracting, setIsExtracting] = useState<boolean>(false);
  const [extractionResult, setExtractionResult] = useState<{
    origin: InferenceOrigin;
    latencyMs: number;
    rawOutput?: string;
    modelProtocol?: string;
  } | null>(null);

  // Active Draft Editing state
  const [editingReport, setEditingReport] = useState<ReliefReport | null>(null);

  // Ambiguity and Clarification state (Phase 2B.1 Zero-Guess Engine)
  const [extractionAmbiguity, setExtractionAmbiguity] = useState<{
    needsClarification: boolean;
    missingFields: string[];
    clarificationPrompt: string | null;
  } | null>(null);

  // Form structured fields
  const [selectedShelterId, setSelectedShelterId] = useState<string>('shelter-hope-haven');
  const [item, setItem] = useState<string>('food packets');
  const [category, setCategory] = useState<ItemCategory>('food');
  const [quantity, setQuantity] = useState<number | ''>(120);
  const [unit, setUnit] = useState<string>('packets');
  const [urgency, setUrgency] = useState<UrgencyLevel>('critical');
  const [peopleAffected, setPeopleAffected] = useState<number | ''>(180);
  const [locationName, setLocationName] = useState<string>('North District Community Center, Sector 4');
  const [description, setDescription] = useState<string>(
    'Severe ration shortage. Road access cut off at Sector 4 North bridge. 180 evacuees in gym, need 120 food ration packets ASAP before dinner.'
  );
  const [confidence, setConfidence] = useState<number>(0.96);

  // Status message
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  // Filter state for report list
  const [filterCategory, setFilterCategory] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Sample observation shortcuts for judging
  const sampleObservations = [
    {
      title: 'Hope Haven Food Shortage (120 Packets)',
      text: 'Road access cut off at Sector 4 North bridge. 180 evacuees in gym, need 120 food ration packets ASAP before dinner. We only have 20 left in pantry.',
      shelterId: 'shelter-hope-haven'
    },
    {
      title: 'Ambiguous Observation (Needs Quantity)',
      text: 'Water problem in Sector 4.',
      shelterId: 'shelter-hope-haven'
    },
    {
      title: 'Casualties Stated (Needs Supply Count)',
      text: 'Need medical supplies urgently for 80 casualties.',
      shelterId: 'shelter-summit'
    },
    {
      title: 'Summit Point Water Filters (35 Kits)',
      text: 'Municipal pipes contaminated by flood waters. 90 evacuees at Highland High need 35 water purification kits immediately.',
      shelterId: 'shelter-summit'
    },
    {
      title: 'Pediatric Medical Emergency (25 Boxes)',
      text: 'High fever and respiratory distress among 40 evacuated infants. Urgently need 25 boxes of pediatric antibiotics.',
      shelterId: 'shelter-summit'
    }
  ];

  const handleExtractAI = async () => {
    if (!observationText.trim()) {
      setStatusMessage({ type: 'error', text: 'Please enter a field observation before extracting.' });
      return;
    }

    setIsExtracting(true);
    setStatusMessage(null);

    try {
      const result = await extractReportFromObservation(observationText, {
        privacyMode: aiPrivacyMode
      });
      const data = result.data;

      setItem(data.item);
      setCategory(data.category);
      setQuantity(data.quantity !== null ? data.quantity : '');
      setUnit(data.unit);
      setUrgency(data.urgency);
      setPeopleAffected(data.peopleAffected !== null ? data.peopleAffected : '');

      // Privacy Guard: Do NOT copy raw observation verbatim into description.
      // Generate a structured need summary based on extracted parameters:
      const structuredDescription = `${data.quantity !== null ? data.quantity : '[Quantity pending]'} ${data.unit} of ${data.item} required (Urgency: ${data.urgency}).`;
      setDescription(structuredDescription);
      setIsDescriptionSafeToShare(false); // Default to unvetted, safe privacy state
      setConfidence(data.confidence);

      setExtractionAmbiguity({
        needsClarification: data.needsClarification,
        missingFields: data.missingFields,
        clarificationPrompt: data.clarificationPrompt
      });

      setExtractionResult({
        origin: result.origin,
        latencyMs: result.latencyMs,
        rawOutput: result.rawOutput,
        modelProtocol: result.modelProtocol
      });

      const originName = result.origin === 'on_device' 
        ? 'Gemini Nano (Chrome On-Device)' 
        : result.origin === 'in_cloud' 
        ? 'Firebase AI Logic (Gemini 2.5 Flash Cloud)' 
        : 'Deterministic Offline Rule Parser (100% Local)';

      if (data.needsClarification) {
        setStatusMessage({
          type: 'info',
          text: `Extracted via ${originName} in ${result.latencyMs}ms. ⚠️ Ambiguity detected: Please clarify the missing fields before submitting.`
        });
      } else {
        setStatusMessage({
          type: 'success',
          text: `Structured fields extracted successfully via ${originName} in ${result.latencyMs}ms.`
        });
      }
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: `Extraction failed: ${err.message}`
      });
    } finally {
      setIsExtracting(false);
    }
  };

  const handleStartEdit = (report: ReliefReport) => {
    const check = isReportEligibleForEdit(report);
    if (!check.eligible) {
      setStatusMessage({
        type: 'error',
        text: check.reason || 'Report cannot be edited.'
      });
      return;
    }

    setEditingReport(report);
    setSelectedShelterId(report.shelterId);
    setLocationName(report.location);
    setItem(report.item);
    setCategory(report.category);
    setQuantity(report.quantity !== null ? report.quantity : '');
    setUnit(report.unit);
    setUrgency(report.urgency);
    setPeopleAffected(report.peopleAffected !== null ? report.peopleAffected : '');
    setDescription(report.description);
    setObservationText(report.rawObservation || '');
    setIsDescriptionSafeToShare(report.isDescriptionSafeToShare || false);
    setConfidence(report.confidence);
    setExtractionResult({
      origin: report.inferenceOrigin,
      latencyMs: report.inferenceLatencyMs || 0
    });
    setStatusMessage({
      type: 'info',
      text: `Editing local report draft "${report.id}". Modify fields and click "Save Changes to Draft". Original report UUID and author identity are preserved.`
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleCancelEdit = () => {
    setEditingReport(null);
    setObservationText('');
    setExtractionResult(null);
    setExtractionAmbiguity(null);
    setIsDescriptionSafeToShare(false);
    setItem('food packets');
    setCategory('food');
    setQuantity(120);
    setUnit('packets');
    setUrgency('critical');
    setPeopleAffected(180);
    setSelectedShelterId('shelter-hope-haven');
    setLocationName('North District Community Center, Sector 4');
    setDescription(
      'Severe ration shortage. Road access cut off at Sector 4 North bridge. 180 evacuees in gym, need 120 food ration packets ASAP before dinner.'
    );
    setConfidence(0.96);
    setStatusMessage({
      type: 'info',
      text: 'Edit mode cancelled. Stored report was not changed.'
    });
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();

    const numQuantity = typeof quantity === 'number' ? quantity : parseFloat(String(quantity));
    if (!item.trim() || !isStrictPositiveQuantity(numQuantity)) {
      setStatusMessage({ 
        type: 'error', 
        text: 'Item name and a positive verified finite quantity are required. Please clarify the missing quantity before saving.' 
      });
      return;
    }

    const numPeople = peopleAffected === '' || isNaN(Number(peopleAffected))
      ? 0
      : Math.max(0, Math.round(Number(peopleAffected)));

    const shelter = shelters.find(s => s.id === selectedShelterId);
    const shelterName = shelter?.name || 'Assigned Relief Sector';
    const now = new Date().toISOString();

    // -------------------------------------------------------------
    // BRANCH A: In-Place Editing of Existing Local Report Draft
    // -------------------------------------------------------------
    if (editingReport) {
      try {
        const updated = await saveReportDraft(
          editingReport.id,
          {
            shelterId: selectedShelterId,
            shelterName,
            location: locationName || shelter?.location.name || 'Unspecified Sector',
            item: item.trim(),
            category,
            quantity: Math.round(numQuantity),
            unit: unit.trim() || 'units',
            urgency,
            peopleAffected: numPeople,
            description: description.trim(),
            rawObservation: observationText,
            confidence,
            needsClarification: false,
            missingFields: [],
            clarificationPrompt: null,
            syncPrivacyMode: getSyncPrivacyMode(),
            isDescriptionSafeToShare
          },
          {
            id: user?.id || 'anon',
            displayName: user?.displayName || 'Field Volunteer',
            role: user?.role || 'volunteer'
          },
          syncMode === 'local_only' ? 'local_only' : 'cloud_sync'
        );

        if (effectiveOnline && syncMode === 'cloud_sync') {
          triggerSync().catch(console.error);
        }

        setStatusMessage({
          type: 'success',
          text: `Report "${updated.id}" changes saved locally to IndexedDB! Synced queue updated with version v${updated.version}.`
        });

        // Cleanly clear draft editor state
        setEditingReport(null);
        setObservationText('');
        setExtractionResult(null);
        setExtractionAmbiguity(null);
        setItem('food packets');
        setCategory('food');
        setQuantity(120);
        setUnit('packets');
        setUrgency('critical');
        setPeopleAffected(180);
        setSelectedShelterId('shelter-hope-haven');
        setLocationName('North District Community Center, Sector 4');
        setDescription(
          'Severe ration shortage. Road access cut off at Sector 4 North bridge. 180 evacuees in gym, need 120 food ration packets ASAP before dinner.'
        );
        setConfidence(0.96);
      } catch (err: any) {
        const isQuota = isQuotaExceededError(err);
        setStatusMessage({
          type: 'error',
          text: isQuota
            ? 'Storage Quota Exceeded: Browser local storage is full. Changes were not saved.'
            : `Failed saving report changes: ${formatStorageErrorMessage(err)}`
        });
      }
      return;
    }

    // -------------------------------------------------------------
    // BRANCH B: Create Brand-New Report
    // -------------------------------------------------------------
    const reportId = `rep-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

    const newReport: ReliefReport = {
      id: reportId,
      shelterId: selectedShelterId,
      shelterName,
      reporter: user?.displayName || 'Field Operative',
      reporterRole: user?.role || 'volunteer',
      location: locationName || shelter?.location.name || 'Unspecified Sector',
      item: item.trim(),
      category,
      quantity: Math.round(numQuantity),
      unit: unit.trim() || 'units',
      urgency,
      peopleAffected: numPeople,
      description: description.trim(),
      rawObservation: observationText,
      timestamp: now,
      confidence,
      inferenceOrigin: extractionResult?.origin || 'manual',
      inferenceLatencyMs: extractionResult?.latencyMs,
      status: 'validated',
      syncState: syncMode === 'local_only' ? 'local_only' : 'queued',
      syncedAt: undefined,
      lastModified: now,
      version: 1,
      isSeededDemo: false,
      needsClarification: false, // Confirmed & verified by human volunteer
      missingFields: [],
      clarificationPrompt: null,
      syncPrivacyMode: getSyncPrivacyMode(),
      isDescriptionSafeToShare
    };

    try {
      // 1. Persist directly in IndexedDB (zero data loss on refresh)
      await db.reports.put(newReport);

      // 2. Enqueue sync operation for reliable queueing
      await enqueueSync('reports', 'create', newReport);

      // 3. Record audit log
      await recordAuditLog(
        { id: user?.id || 'anon', name: user?.displayName || 'Field Volunteer', role: user?.role || 'volunteer' },
        'report_created',
        'report',
        reportId,
        { item: newReport.item, quantity: newReport.quantity, shelter: shelterName, syncState: newReport.syncState }
      );

      // 4. Trigger cloud sync if online and live Firebase is active
      if (effectiveOnline && syncMode === 'cloud_sync') {
        triggerSync().catch(console.error);
      }

      // 5. Notify storage telemetry of local database mutation
      notifyStorageMutation();

      setStatusMessage({
        type: 'success',
        text: syncMode === 'cloud_sync'
          ? (effectiveOnline 
              ? 'Report saved locally; synchronizing with Cloud Firestore...' 
              : 'Report saved to local IndexedDB! Queued for synchronization once network returns.')
          : 'Report saved to local IndexedDB (Local-Only Mode: Live Firebase unconfigured).'
      });

      // Clear observation
      setObservationText('');
      setExtractionResult(null);
      setIsDescriptionSafeToShare(false);
    } catch (err: any) {
      const isQuota = isQuotaExceededError(err);
      setStatusMessage({ 
        type: 'error', 
        text: isQuota 
          ? 'Storage Quota Exceeded: Browser local storage is full. Existing reports and sync queues have been preserved. Free device space or sync records to continue saving.'
          : `Failed saving report: ${formatStorageErrorMessage(err)}` 
      });
    }
  };

  const filteredReports = reports.filter(r => {
    if (filterCategory !== 'all' && r.category !== filterCategory) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      return r.item.toLowerCase().includes(q) || 
             r.shelterName.toLowerCase().includes(q) || 
             r.description.toLowerCase().includes(q);
    }
    return true;
  });

  return (
    <div className="space-y-6">
      {/* Module Title Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-slate-900">
              Offline Field Observation & Hybrid AI Extraction
            </h2>
            <span className="bg-orange-100 text-orange-800 text-[11px] font-semibold px-2 py-0.5 rounded">
              Module 3 & 4
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Volunteers record unstructured observations offline. Chrome On-Device Gemini Nano structures and validates reports with zero latency.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {!effectiveOnline && (
            <span className="flex items-center gap-1.5 bg-rose-50 border border-rose-200 text-rose-700 px-3 py-1 rounded-lg text-xs font-semibold">
              <WifiOff className="h-3.5 w-3.5 text-rose-600" />
              <span>Offline Persistence Active</span>
            </span>
          )}
        </div>
      </div>

      {statusMessage && (
        <div className={`p-3.5 rounded-lg text-xs font-medium border flex items-center justify-between ${
          statusMessage.type === 'success' 
            ? 'bg-emerald-50 text-emerald-800 border-emerald-200' 
            : statusMessage.type === 'error'
            ? 'bg-rose-50 text-rose-800 border-rose-200'
            : 'bg-sky-50 text-sky-800 border-sky-200'
        }`}>
          <span>{statusMessage.text}</span>
          <button onClick={() => setStatusMessage(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer">×</button>
        </div>
      )}

      {/* Main Form Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Natural Language Input & AI Trigger */}
        <div className="lg:col-span-5 space-y-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <Sparkles className="h-4 w-4 text-orange-500" />
                <span>Unstructured Field Observation</span>
              </h3>
              <span className="text-[10px] bg-slate-100 text-slate-600 px-2 py-0.5 rounded font-mono">
                Plain Speech / Text
              </span>
            </div>

            {/* AI Privacy Guard Mode Selection */}
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                  <span className="text-xs font-bold text-slate-800">AI Privacy Mode</span>
                </div>
                <div className="flex items-center gap-1 bg-white border border-slate-200 rounded-lg p-0.5">
                  <button
                    type="button"
                    onClick={() => setAIPrivacyMode('local_only')}
                    className={`text-[11px] font-semibold px-2.5 py-1 rounded transition cursor-pointer ${
                      aiPrivacyMode === 'local_only'
                        ? 'bg-emerald-600 text-white shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Local-Only (Private)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (aiPrivacyMode === 'local_only') {
                        setShowHybridConfirmModal(true);
                      }
                    }}
                    className={`text-[11px] font-semibold px-2.5 py-1 rounded transition cursor-pointer ${
                      aiPrivacyMode === 'hybrid'
                        ? 'bg-amber-600 text-white shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Hybrid AI
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-slate-500">
                {aiPrivacyMode === 'local_only' ? (
                  <span className="flex items-center gap-1 text-emerald-700 font-medium">
                    <Lock className="h-3 w-3 inline shrink-0" />
                    Inference is strictly confined to this device. No observation text leaves your browser.
                  </span>
                ) : (
                  <span className="flex items-center gap-1 text-amber-700 font-medium">
                    <Globe className="h-3 w-3 inline shrink-0" />
                    Warning: Hybrid mode may transmit field observation text to Google Cloud if on-device model is unavailable.
                  </span>
                )}
              </p>
            </div>

            <textarea
              rows={4}
              value={observationText}
              onChange={(e) => setObservationText(e.target.value)}
              placeholder="e.g., Road access cut off at Sector 4 North bridge. 180 evacuees in gym, need 120 food ration packets ASAP before dinner. Pantry only has 20 packets left."
              className="w-full text-xs p-3 rounded-lg border border-slate-300 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none transition"
            />

            {/* Quick Sample Prompts */}
            <div>
              <span className="text-[11px] font-semibold text-slate-500 block mb-1.5">
                Quick Test Observations (Click to Load):
              </span>
              <div className="space-y-1.5">
                {sampleObservations.map((sample, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setObservationText(sample.text);
                      setSelectedShelterId(sample.shelterId);
                    }}
                    className="w-full text-left text-xs bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded p-2 text-slate-700 transition cursor-pointer"
                  >
                    <span className="font-semibold text-slate-900 block">{sample.title}</span>
                    <span className="text-[11px] text-slate-500 truncate block">{sample.text}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* AI Extraction Button */}
            <button
              type="button"
              onClick={handleExtractAI}
              disabled={isExtracting || !observationText.trim()}
              className={`w-full disabled:opacity-50 text-white font-semibold text-xs py-2.5 px-4 rounded-lg transition flex items-center justify-center gap-2 shadow-xs cursor-pointer ${
                aiPrivacyMode === 'local_only'
                  ? 'bg-slate-900 hover:bg-slate-800'
                  : 'bg-amber-800 hover:bg-amber-700'
              }`}
            >
              <Sparkles className={`h-4 w-4 text-orange-400 ${isExtracting ? 'animate-spin' : ''}`} />
              <span>
                {isExtracting
                  ? 'Extracting...'
                  : aiPrivacyMode === 'local_only'
                  ? 'Extract Report via Local AI (100% Private)'
                  : 'Extract Report via Hybrid AI (Cloud Fallback Allowed)'}
              </span>
            </button>

            {/* Extraction Transparency Box */}
            {extractionResult && (
              <div className="bg-slate-50 rounded-lg p-3 border border-slate-200 text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700">Inference Origin</span>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                    extractionResult.origin === 'on_device'
                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                      : extractionResult.origin === 'in_cloud'
                      ? 'bg-sky-100 text-sky-800 border border-sky-300'
                      : 'bg-purple-100 text-purple-800 border border-purple-300'
                  }`}>
                    {extractionResult.origin.replace('_', ' ')}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-500 text-[11px]">
                  <span>Inference Latency:</span>
                  <span className="font-mono font-semibold text-slate-700">{extractionResult.latencyMs} ms</span>
                </div>
                <div className="flex items-center justify-between text-slate-500 text-[11px]">
                  <span>Model Protocol:</span>
                  <span className="font-semibold text-slate-700">
                    {extractionResult.modelProtocol || (
                      extractionResult.origin === 'on_device'
                        ? 'Gemini Nano (Chrome Prompt API - On-Device)'
                        : extractionResult.origin === 'in_cloud'
                        ? 'Firebase AI Logic (Gemini 2.5 Flash Cloud)'
                        : 'Deterministic Offline Rule Parser (100% Local)'
                    )}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Structured & Validated Report Form */}
        <div className="lg:col-span-7 space-y-4">
          {editingReport && (
            <div className="bg-amber-50 border border-amber-300 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-xs">
              <div className="flex items-start gap-2.5">
                <Edit3 className="h-4 w-4 text-amber-700 mt-0.5 shrink-0" />
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-xs text-amber-900">Editing Local Report Draft</span>
                    <span className="font-mono text-[11px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-semibold">{editingReport.id}</span>
                  </div>
                  <p className="text-[11px] text-amber-700 mt-0.5">
                    Original reporter: <span className="font-semibold">{editingReport.reporter}</span> • Created: {new Date(editingReport.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} • Version: v{editingReport.version || 1}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCancelEdit}
                className="self-end sm:self-auto text-xs bg-white border border-amber-300 hover:bg-amber-100 text-amber-800 font-semibold px-3 py-1.5 rounded-lg cursor-pointer transition shadow-2xs"
              >
                Cancel Edit
              </button>
            </div>
          )}

          <form onSubmit={handleSubmitReport} className="bg-white rounded-xl border border-slate-200 shadow-2xs p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {editingReport ? 'Edit Field Report Draft' : 'Validated Report Schema'}
                </h3>
                <p className="text-xs text-slate-500">
                  {editingReport ? 'Modifies existing local IndexedDB record in-place' : 'Adheres strictly to reliefReportSchema'}
                </p>
              </div>
              <span className="text-[11px] font-semibold text-slate-600 bg-slate-100 px-2 py-0.5 rounded">
                Confidence: {Math.round(confidence * 100)}%
              </span>
            </div>

            {/* Phase 2B.1 Zero-Guess Clarification Banner */}
            {extractionAmbiguity?.needsClarification && (
              <div className="bg-amber-50 border border-amber-300 rounded-lg p-3.5 space-y-2 text-xs text-amber-900">
                <div className="flex items-center gap-2 font-bold text-amber-800">
                  <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                  <span>Human Verification Required</span>
                </div>
                <p className="text-amber-800 font-medium">
                  {extractionAmbiguity.clarificationPrompt}
                </p>
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-[11px] font-semibold text-amber-700">Missing / Unresolved fields:</span>
                  {extractionAmbiguity.missingFields.map(field => (
                    <span key={field} className="bg-amber-100 text-amber-900 font-mono text-[10px] px-2 py-0.5 rounded border border-amber-300 font-bold uppercase">
                      {field}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Shelter Selection */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Target Shelter / Relief Hub
                </label>
                <select
                  value={selectedShelterId}
                  onChange={(e) => {
                    setSelectedShelterId(e.target.value);
                    const s = shelters.find(sh => sh.id === e.target.value);
                    if (s) setLocationName(s.location.name);
                  }}
                  className="w-full text-xs p-2 rounded-md border border-slate-300 bg-white"
                >
                  {shelters.map(s => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>

              {/* Location Name */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Location / Zone
                </label>
                <input
                  type="text"
                  value={locationName}
                  onChange={(e) => setLocationName(e.target.value)}
                  className="w-full text-xs p-2 rounded-md border border-slate-300"
                  required
                />
              </div>

              {/* Item Name */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold text-slate-700">
                    Supply Item Needed
                  </label>
                  {extractionAmbiguity?.missingFields.includes('item') && (
                    <span className="text-[10px] font-bold text-amber-700 bg-amber-100 border border-amber-300 px-1.5 py-0.5 rounded">
                      Required
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  value={item}
                  onChange={(e) => setItem(e.target.value)}
                  placeholder="e.g. food packets"
                  className="w-full text-xs p-2 rounded-md border border-slate-300"
                  required
                />
              </div>

              {/* Category */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Logistical Category
                </label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as ItemCategory)}
                  className="w-full text-xs p-2 rounded-md border border-slate-300 bg-white"
                >
                  <option value="food">Food & Rations</option>
                  <option value="water">Clean Water & Purification</option>
                  <option value="medical">Medical & Pharmaceuticals</option>
                  <option value="shelter">Shelter & Bedding</option>
                  <option value="sanitation">Hygiene & Sanitation</option>
                  <option value="power">Emergency Power & Fuel</option>
                  <option value="logistics">Logistical Transport</option>
                </select>
              </div>

              {/* Quantity */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold text-slate-700">
                    Deficit Quantity
                  </label>
                  {extractionAmbiguity?.missingFields.includes('quantity') && (quantity === '' || Number(quantity) <= 0) && (
                    <span className="text-[10px] font-bold text-amber-800 bg-amber-100 border border-amber-300 px-1.5 py-0.5 rounded flex items-center gap-1">
                      <AlertTriangle className="h-3 w-3 text-amber-600" />
                      Specify Quantity
                    </span>
                  )}
                </div>
                <input
                  type="number"
                  min="1"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value === '' ? '' : Number(e.target.value))}
                  placeholder="Enter verified quantity"
                  className={`w-full text-xs p-2 rounded-md border font-mono font-bold ${
                    extractionAmbiguity?.missingFields.includes('quantity') && (quantity === '' || Number(quantity) <= 0)
                      ? 'border-amber-400 bg-amber-50/40 focus:border-amber-600 focus:ring-1 focus:ring-amber-500'
                      : 'border-slate-300'
                  }`}
                  required
                />
              </div>

              {/* Unit */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Unit of Measure
                </label>
                <input
                  type="text"
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                  placeholder="packets, kits, boxes, liters"
                  className="w-full text-xs p-2 rounded-md border border-slate-300"
                  required
                />
              </div>

              {/* Urgency */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Urgency Level
                </label>
                <select
                  value={urgency}
                  onChange={(e) => setUrgency(e.target.value as UrgencyLevel)}
                  className={`w-full text-xs p-2 rounded-md border font-bold ${
                    urgency === 'critical' ? 'bg-rose-50 text-rose-700 border-rose-300' :
                    urgency === 'high' ? 'bg-orange-50 text-orange-700 border-orange-300' :
                    'bg-slate-50 text-slate-700 border-slate-300'
                  }`}
                >
                  <option value="critical">Critical (Exhaustion &lt; 6 hrs)</option>
                  <option value="high">High (Exhaustion &lt; 24 hrs)</option>
                  <option value="medium">Medium (Replenishment)</option>
                  <option value="low">Low (Routine Monitoring)</option>
                </select>
              </div>

              {/* People Affected */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold text-slate-700">
                    People / Evacuees Affected
                  </label>
                  {peopleAffected === '' && (
                    <span className="text-[10px] text-slate-400 font-medium">
                      Optional
                    </span>
                  )}
                </div>
                <input
                  type="number"
                  min="0"
                  value={peopleAffected}
                  onChange={(e) => setPeopleAffected(e.target.value === '' ? '' : Number(e.target.value))}
                  placeholder="Unknown (Optional)"
                  className="w-full text-xs p-2 rounded-md border border-slate-300 font-mono"
                />
              </div>
            </div>

            {/* Operational Description */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Field Situation Description
              </label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full text-xs p-2 rounded-md border border-slate-300"
              />
            </div>

            {/* Vetted Description Privacy Guard Control */}
            <div className="flex items-start gap-2 bg-slate-50 border border-slate-200 p-2.5 rounded-lg">
              <input
                type="checkbox"
                id="vetted-description"
                checked={isDescriptionSafeToShare}
                onChange={(e) => setIsDescriptionSafeToShare(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-orange-600 focus:ring-orange-500 cursor-pointer"
              />
              <label htmlFor="vetted-description" className="text-xs text-slate-700 cursor-pointer select-none">
                <span className="font-semibold block text-slate-800">Vetted Description (Safe to share with cloud coordinators)</span>
                <span className="text-[11px] text-slate-500 block mt-0.5">
                  When unchecked, privacy-preserving synchronization excludes unvetted free text and synchronizes only verified structured quantities (item, quantity, urgency, sector).
                </span>
              </label>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2">
              <span className="text-[11px] text-slate-500">
                {editingReport 
                  ? 'Edits save in-place to IndexedDB without duplicate reports or queue corruption.' 
                  : 'Data persists in IndexedDB & synchronizes upon reconnection.'}
              </span>
              <div className="flex items-center gap-2 self-end sm:self-auto">
                {editingReport && (
                  <button
                    type="button"
                    onClick={handleCancelEdit}
                    className="border border-slate-300 hover:bg-slate-100 text-slate-700 font-semibold text-xs px-3.5 py-2.5 rounded-lg transition cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  className="bg-orange-600 hover:bg-orange-700 text-white font-semibold text-xs px-5 py-2.5 rounded-lg flex items-center gap-1.5 transition shadow-sm cursor-pointer"
                >
                  {editingReport ? (
                    <>
                      <Edit3 className="h-3.5 w-3.5" />
                      <span>Save Changes to Draft</span>
                    </>
                  ) : (
                    <>
                      <Send className="h-3.5 w-3.5" />
                      <span>Queue &amp; Submit Report</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>

      {/* Reports Data Table with Sync & Origin Badges */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xs p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Recorded Field Reports ({reports.length})
            </h3>
            <p className="text-xs text-slate-500">
              Complete offline audit trail stored locally in IndexedDB
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2.5" />
              <input
                type="text"
                placeholder="Search reports..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="text-xs pl-8 pr-3 py-1.5 border border-slate-200 rounded-lg w-40 sm:w-52"
              />
            </div>

            <select
              value={filterCategory}
              onChange={(e) => setFilterCategory(e.target.value)}
              className="text-xs py-1.5 px-2 border border-slate-200 rounded-lg bg-white"
            >
              <option value="all">All Categories</option>
              <option value="food">Food</option>
              <option value="water">Water</option>
              <option value="medical">Medical</option>
              <option value="shelter">Shelter</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-slate-600">
                <th className="py-2.5 px-3 font-semibold">Urgency</th>
                <th className="py-2.5 px-3 font-semibold">Item &amp; Deficit</th>
                <th className="py-2.5 px-3 font-semibold">Shelter</th>
                <th className="py-2.5 px-3 font-semibold">Sync Status</th>
                <th className="py-2.5 px-3 font-semibold">Inference Origin</th>
                <th className="py-2.5 px-3 font-semibold">Reporter</th>
                <th className="py-2.5 px-3 font-semibold">Timestamp</th>
                <th className="py-2.5 px-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredReports.map((report) => (
                <tr key={report.id} className="hover:bg-slate-50/60 transition">
                  <td className="py-2.5 px-3">
                    <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded ${
                      report.urgency === 'critical' ? 'bg-rose-100 text-rose-800' :
                      report.urgency === 'high' ? 'bg-orange-100 text-orange-800' :
                      'bg-slate-100 text-slate-700'
                    }`}>
                      {report.urgency}
                    </span>
                  </td>

                  <td className="py-2.5 px-3">
                    <div className="font-bold text-slate-900">
                      {report.quantity} {report.unit} {report.item}
                    </div>
                    <div className="text-[11px] text-slate-500 max-w-xs truncate">
                      {report.description}
                    </div>
                  </td>

                  <td className="py-2.5 px-3 text-slate-800 font-medium">
                    {report.shelterName}
                  </td>

                  <td className="py-2.5 px-3">
                    <span className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded ${
                      report.syncState === 'synced' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' :
                      report.syncState === 'syncing' ? 'bg-sky-50 text-sky-700 border border-sky-200' :
                      report.syncState === 'failed' ? 'bg-rose-50 text-rose-700 border border-rose-200' :
                      report.syncState === 'local_only' ? 'bg-slate-100 text-slate-700 border border-slate-200' :
                      'bg-amber-50 text-amber-700 border border-amber-200'
                    }`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${
                        report.syncState === 'synced' ? 'bg-emerald-500' :
                        report.syncState === 'syncing' ? 'bg-sky-500 animate-pulse' :
                        report.syncState === 'failed' ? 'bg-rose-500' :
                        report.syncState === 'local_only' ? 'bg-slate-400' :
                        'bg-amber-500'
                      }`}></span>
                      {report.syncState === 'synced' ? 'Synced' :
                       report.syncState === 'syncing' ? 'Syncing...' :
                       report.syncState === 'failed' ? 'Sync Failed' :
                       report.syncState === 'local_only' ? 'Local Only' :
                       'Local Queue'}
                    </span>
                  </td>

                  <td className="py-2.5 px-3">
                    <span className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                      report.inferenceOrigin === 'on_device' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' :
                      report.inferenceOrigin === 'in_cloud' ? 'bg-sky-50 text-sky-800 border border-sky-200' :
                      'bg-slate-100 text-slate-700'
                    }`}>
                      {report.inferenceOrigin === 'on_device' ? '⚡ On-Device Nano' :
                       report.inferenceOrigin === 'in_cloud' ? '☁ Cloud AI' :
                       report.inferenceOrigin === 'rule_fallback' ? 'Offline Rule' : 'Manual'}
                    </span>
                  </td>

                  <td className="py-2.5 px-3 text-slate-600 text-[11px]">
                    {report.reporter}
                  </td>

                  <td className="py-2.5 px-3 text-slate-400 text-[11px] whitespace-nowrap">
                    {new Date(report.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </td>

                  <td className="py-2.5 px-3 text-right whitespace-nowrap">
                    {report.syncState === 'synced' ? (
                      <span
                        title="Already synchronized to Cloud Firestore. Cloud records cannot be edited as local drafts."
                        className="text-slate-400 text-[11px] inline-flex items-center gap-1 font-medium cursor-default"
                      >
                        <CheckCircle2 className="h-3 w-3 text-emerald-500" />
                        <span>Locked</span>
                      </span>
                    ) : report.syncState === 'syncing' ? (
                      <span
                        title="Report is currently synchronizing. Please wait for sync to finish."
                        className="text-slate-400 text-[11px] inline-flex items-center gap-1 font-medium cursor-wait"
                      >
                        <RefreshCw className="h-3 w-3 animate-spin text-sky-500" />
                        <span>Syncing</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleStartEdit(report)}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-orange-700 bg-orange-50 hover:bg-orange-100 border border-orange-200 px-2.5 py-1 rounded-md transition cursor-pointer"
                        title="Edit this locally saved report draft"
                      >
                        <Edit3 className="h-3 w-3" />
                        <span>Edit</span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {/* Hybrid AI Mode Confirmation Dialog */}
      {showHybridConfirmModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-xl max-w-md w-full p-5 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center gap-2.5 text-amber-600">
              <AlertTriangle className="h-5 w-5" />
              <h3 className="font-bold text-sm text-slate-900">Enable Cloud Hybrid AI Fallback?</h3>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              In <strong>Hybrid Mode</strong>, AidMesh attempts on-device inference first, but will <strong>automatically transmit your field observation text to Google Cloud AI (Gemini 2.5 Flash)</strong> across the internet whenever the local Gemini Nano model is unavailable, downloading, or unsupported.
            </p>
            <p className="text-xs text-slate-600 font-medium">
              In <strong>Local-Only Mode</strong>, observation text never leaves your device under any condition.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowHybridConfirmModal(false)}
                className="text-xs px-3 py-1.5 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 font-semibold cursor-pointer"
              >
                Keep Local-Only
              </button>
              <button
                type="button"
                onClick={() => {
                  setAIPrivacyMode('hybrid');
                  setShowHybridConfirmModal(false);
                }}
                className="text-xs px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer"
              >
                I Understand, Enable Hybrid Mode
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
