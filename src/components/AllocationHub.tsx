import React, { useState } from 'react';
import { db } from '../db';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth } from '../context/AuthContext';
import { 
  generateResourceRecommendations, 
  type MatchingResult 
} from '../services/resourceMatching';
import { 
  approveAllocation, 
  rejectAllocation, 
  cancelAllocation,
  dispatchAllocation, 
  receiveAllocation 
} from '../services/allocationService';
import { 
  notifyStorageMutation, 
  isQuotaExceededError, 
  formatStorageErrorMessage 
} from '../services/storagePersistence';
import type { Allocation, AllocationStatus } from '../types';
import { 
  ArrowRightLeft, 
  Sparkles, 
  CheckCircle2, 
  XCircle, 
  Truck, 
  PackageCheck, 
  AlertTriangle, 
  ShieldAlert, 
  Info,
  Clock,
  ArrowRight
} from 'lucide-react';

export const AllocationHub: React.FC = () => {
  const { user, role } = useAuth();

  const shelters = useLiveQuery(() => db.shelters.toArray(), []) || [];
  const inventory = useLiveQuery(() => db.inventory.toArray(), []) || [];
  const reports = useLiveQuery(() => db.reports.toArray(), []) || [];
  const rawAllocations = useLiveQuery(() => db.allocations.toArray(), []) || [];
  const allocations = [...rawAllocations].sort((a, b) => 
    new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );

  const [matchingResult, setMatchingResult] = useState<MatchingResult | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);
  const [filterStatus, setFilterStatus] = useState<string>('all');

  // Trigger Intelligent Supply-Demand Matcher
  const handleRunMatcher = () => {
    setActionFeedback(null);
    const result = generateResourceRecommendations(shelters, inventory, reports, allocations);
    setMatchingResult(result);

    if (result.recommendations.length > 0) {
      setActionFeedback({
        type: 'info',
        message: `Generated ${result.recommendations.length} transfer recommendation(s). Review calculation breakdowns below.`
      });
    } else {
      setActionFeedback({
        type: 'info',
        message: 'No transferable surplus matched against existing deficits, or all surplus is already committed.'
      });
    }
  };

  // Propose a generated recommendation into the system
  const handleProposeRecommendation = async (rec: Allocation) => {
    try {
      await db.allocations.put(rec);
      notifyStorageMutation();
      // Remove from temporary recommendation view
      setMatchingResult(prev => prev ? {
        ...prev,
        recommendations: prev.recommendations.filter(r => r.id !== rec.id)
      } : null);

      setActionFeedback({
        type: 'success',
        message: `Proposed transfer of ${rec.quantity} ${rec.unit} from ${rec.sourceShelterName} to ${rec.targetShelterName}. Awaiting coordinator approval.`
      });
    } catch (err: any) {
      const isQuota = isQuotaExceededError(err);
      setActionFeedback({ 
        type: 'error', 
        message: isQuota
          ? 'Storage Quota Exceeded: Cannot save allocation proposal because browser storage is full. Existing data is preserved.'
          : `Failed to propose: ${formatStorageErrorMessage(err)}` 
      });
    }
  };

  const handleApprove = async (allocation: Allocation) => {
    if (!user) return;
    const res = await approveAllocation(allocation, user);
    if (res.success) {
      setActionFeedback({ type: 'success', message: res.message });
    } else {
      setActionFeedback({ type: 'error', message: res.message });
    }
  };

  const handleReject = async (allocationId: string) => {
    if (!user) return;
    const res = await rejectAllocation(allocationId, user, 'Operational adjustment by coordinator');
    if (res.success) {
      setActionFeedback({ type: 'success', message: res.message });
    } else {
      setActionFeedback({ type: 'error', message: res.message });
    }
  };

  const handleCancel = async (allocationId: string) => {
    if (!user) return;
    const res = await cancelAllocation(allocationId, user, 'Cancelled by coordinator');
    if (res.success) {
      setActionFeedback({ type: 'success', message: res.message });
    } else {
      setActionFeedback({ type: 'error', message: res.message });
    }
  };

  const handleDispatch = async (allocationId: string) => {
    if (!user) return;
    const res = await dispatchAllocation(allocationId, user);
    if (res.success) {
      setActionFeedback({ type: 'success', message: res.message });
    } else {
      setActionFeedback({ type: 'error', message: res.message });
    }
  };

  const handleReceive = async (allocationId: string) => {
    if (!user) return;
    const res = await receiveAllocation(allocationId, user);
    if (res.success) {
      setActionFeedback({ type: 'success', message: res.message });
    } else {
      setActionFeedback({ type: 'error', message: res.message });
    }
  };

  const filteredAllocations = allocations.filter(a => {
    if (filterStatus === 'all') return true;
    return a.status === filterStatus;
  });

  return (
    <div className="space-y-6">
      {/* Module Title Banner */}
      <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-slate-900">
              Intelligent Resource Matching &amp; Allocation Workflow
            </h2>
            <span className="bg-orange-100 text-orange-800 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded">
              Modules 8 &amp; 10
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Deterministic supply-demand comparison. Ranks transfers by urgency &amp; distance. Mandates human coordinator approval.
          </p>
        </div>

        <button
          onClick={handleRunMatcher}
          className="bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs px-4 py-2.5 rounded-lg flex items-center gap-2 transition shadow-xs cursor-pointer"
        >
          <Sparkles className="h-4 w-4 text-orange-400" />
          <span>Run Intelligent Resource Matcher</span>
        </button>
      </div>

      {actionFeedback && (
        <div className={`p-3.5 rounded-lg text-xs font-medium border flex items-center justify-between ${
          actionFeedback.type === 'success' 
            ? 'bg-emerald-50 text-emerald-800 border-emerald-200' 
            : actionFeedback.type === 'error'
            ? 'bg-rose-50 text-rose-800 border-rose-200'
            : 'bg-sky-50 text-sky-800 border-sky-200'
        }`}>
          <span>{actionFeedback.message}</span>
          <button onClick={() => setActionFeedback(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer">×</button>
        </div>
      )}

      {/* Mandatory Human-in-the-Loop Advisory Notice */}
      <div className="bg-amber-50 border border-amber-200 p-4 rounded-xl text-xs text-amber-900 space-y-1">
        <div className="flex items-center gap-2 font-bold text-amber-950">
          <ShieldAlert className="h-4 w-4 text-amber-600" />
          <span>HUMAN COORDINATOR APPROVAL MANDATORY</span>
        </div>
        <p className="text-amber-800 text-[11px] leading-relaxed">
          AidMesh never presents AI-generated transfer recommendations as confirmed deliveries. All inter-shelter stock movements
          require positive human approval by a Regional Coordinator or Shelter Manager before transport manifests are released.
          Allocations execute with transactional inventory locking to prevent overselling.
        </p>
      </div>

      {/* Newly Generated AI Recommendations (Awaiting Proposal) */}
      {matchingResult && matchingResult.recommendations.length > 0 && (
        <div className="bg-white rounded-xl border-2 border-orange-400/50 p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <span className="p-1 rounded bg-orange-100 text-orange-600">
                <Sparkles className="h-4 w-4" />
              </span>
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Optimal Resource Matches Detected ({matchingResult.recommendations.length})
                </h3>
                <span className="text-[11px] text-slate-500">
                  Ready for coordinator review and submission to allocation pipeline
                </span>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            {matchingResult.recommendations.map((rec) => (
              <div key={rec.id} className="p-4 rounded-lg border border-slate-200 bg-slate-50/50 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-900">
                      TRANSFER {rec.quantity} {rec.unit.toUpperCase()} {rec.item.toUpperCase()}
                    </span>
                    <span className="text-[10px] bg-rose-100 text-rose-800 font-bold px-1.5 py-0.5 rounded">
                      {rec.urgency.toUpperCase()}
                    </span>
                  </div>

                  <button
                    onClick={() => handleProposeRecommendation(rec)}
                    className="bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold px-3 py-1.5 rounded-md transition shadow-2xs cursor-pointer flex items-center gap-1 self-start sm:self-auto"
                  >
                    <span>Propose Transfer</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>

                {/* Transfer route */}
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-semibold text-slate-700">{rec.sourceShelterName}</span>
                  <ArrowRight className="h-3 w-3 text-slate-400" />
                  <span className="font-semibold text-slate-900">{rec.targetShelterName}</span>
                </div>

                {/* Calculation Details Breakdown */}
                {rec.calculationDetails && (
                  <div className="bg-white p-3 rounded border border-slate-200 text-xs grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono">
                    <div>
                      <span className="text-[10px] text-slate-400 block font-sans">Target Demand</span>
                      <span className="font-bold text-slate-800">{rec.calculationDetails.targetInitialDemand} {rec.unit}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block font-sans">On-Hand Stock</span>
                      <span className="font-bold text-slate-800">{rec.calculationDetails.targetCurrentStock} {rec.unit}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block font-sans">Transfer from Surplus</span>
                      <span className="font-bold text-emerald-600">+{rec.calculationDetails.allocatedFromSurplus} {rec.unit}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block font-sans">Remaining Deficit</span>
                      <span className="font-bold text-rose-600">-{rec.calculationDetails.remainingShortage} {rec.unit}</span>
                    </div>
                  </div>
                )}

                <div className="text-[11px] text-slate-600 bg-amber-50/80 border border-amber-200/60 p-2 rounded">
                  <strong>Operational Constraint:</strong> {rec.recommendationReason}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Active Pipeline: Proposed, Approved, Dispatched, Received */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xs p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Active Allocations Pipeline ({allocations.length})
            </h3>
            <p className="text-xs text-slate-500">
              State transitions: Proposed → Approved → Dispatched → Received
            </p>
          </div>

          <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg">
            {['all', 'proposed', 'approved', 'dispatched', 'received', 'cancelled'].map((st) => (
              <button
                key={st}
                onClick={() => setFilterStatus(st)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md capitalize transition cursor-pointer ${
                  filterStatus === st ? 'bg-white text-slate-900 shadow-2xs font-bold' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        {filteredAllocations.length === 0 ? (
          <div className="text-center py-8 text-slate-400 text-xs">
            No allocations currently in this status. Click "Run Intelligent Resource Matcher" above to analyze regional needs.
          </div>
        ) : (
          <div className="space-y-3">
            {filteredAllocations.map((alloc) => (
              <div key={alloc.id} className="p-4 rounded-lg border border-slate-200 bg-white shadow-2xs hover:border-slate-300 transition space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-sm text-slate-900">
                      {alloc.quantity} {alloc.unit} {alloc.item}
                    </span>
                    <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded ${
                      alloc.status === 'proposed' ? 'bg-amber-100 text-amber-800 border border-amber-300' :
                      alloc.status === 'approved' ? 'bg-sky-100 text-sky-800 border border-sky-300' :
                      alloc.status === 'dispatched' ? 'bg-purple-100 text-purple-800 border border-purple-300' :
                      alloc.status === 'received' ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' :
                      alloc.status === 'cancelled' ? 'bg-rose-100 text-rose-800 border border-rose-300' :
                      'bg-slate-100 text-slate-700'
                    }`}>
                      {alloc.status.toUpperCase()}
                    </span>

                    {alloc.syncState === 'queued' && (
                      <span className="text-[10px] bg-amber-50 text-amber-700 border border-amber-200 font-semibold px-2 py-0.5 rounded flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        <span>Queued (Offline)</span>
                      </span>
                    )}

                    {alloc.isRecommendation && (
                      <span className="text-[10px] bg-rose-50 text-rose-700 border border-rose-200 font-semibold px-2 py-0.5 rounded">
                        Pending Coordinator Approval
                      </span>
                    )}
                  </div>

                  {/* State Transition Actions */}
                  <div className="flex items-center gap-2 self-start sm:self-auto">
                    {alloc.status === 'proposed' && (
                      <>
                        <button
                          onClick={() => handleApprove(alloc)}
                          className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold px-3 py-1.5 rounded-md transition shadow-2xs cursor-pointer flex items-center gap-1"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>Approve Transfer</span>
                        </button>
                        <button
                          onClick={() => handleReject(alloc.id)}
                          className="bg-slate-200 hover:bg-rose-100 hover:text-rose-700 text-slate-700 text-xs font-semibold px-3 py-1.5 rounded-md transition cursor-pointer"
                        >
                          Reject
                        </button>
                      </>
                    )}

                    {alloc.status === 'approved' && (
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => handleDispatch(alloc.id)}
                          className="bg-purple-600 hover:bg-purple-700 text-white text-xs font-semibold px-3 py-1.5 rounded-md transition shadow-2xs cursor-pointer flex items-center gap-1"
                        >
                          <Truck className="h-3.5 w-3.5" />
                          <span>Dispatch Shipment</span>
                        </button>
                        <button
                          onClick={() => handleCancel(alloc.id)}
                          className="bg-slate-200 hover:bg-rose-100 hover:text-rose-700 text-slate-700 text-xs font-semibold px-3 py-1.5 rounded-md transition cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    )}

                    {alloc.status === 'cancelled' && (
                      <span className="text-xs text-slate-500 font-semibold flex items-center gap-1">
                        <XCircle className="h-4 w-4 text-slate-400" />
                        <span>Cancelled (Stock Restored)</span>
                      </span>
                    )}

                    {alloc.status === 'dispatched' && (
                      <button
                        onClick={() => handleReceive(alloc.id)}
                        className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold px-3 py-1.5 rounded-md transition shadow-2xs cursor-pointer flex items-center gap-1"
                      >
                        <PackageCheck className="h-3.5 w-3.5" />
                        <span>Mark Received &amp; Stock In</span>
                      </button>
                    )}

                    {alloc.status === 'received' && (
                      <span className="text-xs text-emerald-600 font-semibold flex items-center gap-1">
                        <CheckCircle2 className="h-4 w-4" />
                        <span>Completed &amp; Stocked</span>
                      </span>
                    )}
                  </div>
                </div>

                {/* Logistics Route */}
                <div className="flex items-center gap-2 text-xs bg-slate-50 p-2 rounded border border-slate-100">
                  <span className="text-slate-500">Origin:</span>
                  <span className="font-semibold text-slate-800">{alloc.sourceShelterName}</span>
                  <ArrowRight className="h-3 w-3 text-slate-400" />
                  <span className="text-slate-500">Destination:</span>
                  <span className="font-semibold text-slate-900">{alloc.targetShelterName}</span>
                </div>

                {/* Calculation Details */}
                {alloc.calculationDetails && (
                  <div className="text-xs bg-slate-50 p-2.5 rounded border border-slate-200 space-y-1">
                    <div className="font-semibold text-slate-700 text-[11px]">Calculation Audit:</div>
                    <div className="text-slate-600 text-[11px]">
                      Target demanded {alloc.calculationDetails.targetInitialDemand} {alloc.unit}. On-hand was {alloc.calculationDetails.targetCurrentStock}. 
                      Allocating {alloc.calculationDetails.allocatedFromSurplus} {alloc.unit} from {alloc.sourceShelterName} surplus 
                      leaves <strong>{alloc.calculationDetails.remainingShortage} {alloc.unit} shortage</strong> still outstanding.
                    </div>
                  </div>
                )}

                {/* Audit & actor stamps */}
                <div className="flex flex-wrap items-center gap-3 text-[10px] text-slate-400 pt-1">
                  <span>Proposed by: {alloc.proposedBy}</span>
                  {alloc.approvedBy && <span>• Approved by: {alloc.approvedBy}</span>}
                  {alloc.dispatchedBy && <span>• Dispatched by: {alloc.dispatchedBy}</span>}
                  {alloc.receivedBy && <span>• Received by: {alloc.receivedBy}</span>}
                  <span>• Updated: {new Date(alloc.updatedAt).toLocaleTimeString()}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
