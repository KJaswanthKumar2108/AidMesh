import React, { useState, useEffect } from 'react';
import { db } from '../db';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth } from '../context/AuthContext';
import { useSync } from '../context/SyncContext';
import { StorageHealthIndicator } from './StorageHealthIndicator';
import { isStrictPositiveQuantity } from '../lib/validation';
import { 
  AlertTriangle, 
  Package, 
  ArrowRightLeft, 
  Clock, 
  ShieldAlert, 
  CheckCircle2, 
  FileText,
  MapPin,
  TrendingDown,
  Sparkles,
  ArrowRight
} from 'lucide-react';

interface DashboardProps {
  onNavigate: (tab: string) => void;
}

export const Dashboard: React.FC<DashboardProps> = ({ onNavigate }) => {
  const { role } = useAuth();
  const { effectiveOnline, queuedCount, lastSyncTime } = useSync();

  const reports = useLiveQuery(() => db.reports.toArray(), []) || [];
  const inventory = useLiveQuery(() => db.inventory.toArray(), []) || [];
  const allocations = useLiveQuery(() => db.allocations.toArray(), []) || [];
  const allAuditLogs = useLiveQuery(() => db.auditLogs.toArray(), []) || [];
  const auditLogs = [...allAuditLogs].sort((a, b) => 
    new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  ).slice(0, 6);
  const shelters = useLiveQuery(() => db.shelters.toArray(), []) || [];

  // Compute metrics
  const totalRequests = reports.length;
  const criticalNeeds = reports.filter(r => r.urgency === 'critical').length;
  const totalAvailableStock = inventory.reduce((sum, item) => sum + item.availableQuantity, 0);
  const pendingApprovals = allocations.filter(a => a.status === 'proposed').length;

  // Compute calculated shortages (only confirmed reports with strict positive finite quantities)
  let totalShortageUnits = 0;
  reports.forEach(r => {
    if (r.needsClarification || !isStrictPositiveQuantity(r.quantity)) return;
    const matchingInv = inventory.find(i => i.shelterId === r.shelterId && i.item.toLowerCase() === r.item.toLowerCase());
    const onHand = matchingInv && isStrictPositiveQuantity(matchingInv.availableQuantity) ? matchingInv.availableQuantity : 0;
    if (r.quantity > onHand) {
      totalShortageUnits += (r.quantity - onHand);
    }
  });

  return (
    <div className="space-y-6">
      {/* Humanitarian Crisis Notice & Judging Spotlight */}
      <div className="bg-linear-to-r from-slate-900 via-slate-800 to-slate-900 rounded-xl p-5 text-white shadow-lg border border-slate-700">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="bg-orange-500 text-white font-bold text-[10px] tracking-wider uppercase px-2 py-0.5 rounded">
                Live Scenario
              </span>
              <h2 className="text-lg font-bold tracking-tight">
                Google #BuildHybridAI 2026 Evaluation Sandbox
              </h2>
            </div>
            <p className="text-xs text-slate-300 max-w-2xl">
              Demonstrating on-device structured extraction (Prompt API / Gemini Nano), offline IndexedDB persistence,
              cross-shelter intelligent resource matching (120 needed vs 20 available, 50 transfer), and mandatory coordinator approval.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => onNavigate('field_reporting')}
              className="bg-orange-500 hover:bg-orange-600 text-white px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition shadow-sm cursor-pointer"
            >
              <FileText className="h-3.5 w-3.5" />
              <span>Capture Field Report</span>
            </button>
            <button
              onClick={() => onNavigate('allocations')}
              className="bg-slate-700 hover:bg-slate-600 text-white px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
            >
              <ArrowRightLeft className="h-3.5 w-3.5" />
              <span>Review Approvals ({pendingApprovals})</span>
            </button>
          </div>
        </div>

        {/* 3-Step Demo Scenario Guide Visualized */}
        <div className="mt-4 pt-4 border-t border-slate-700/80 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="bg-slate-800/80 p-3 rounded-lg border border-slate-700">
            <div className="flex items-center justify-between text-orange-400 font-semibold mb-1">
              <span>1. Hope Haven (Zone A)</span>
              <span className="text-[10px] bg-rose-500/20 text-rose-300 px-1.5 py-0.5 rounded">Critical Shortage</span>
            </div>
            <p className="text-slate-300 text-[11px]">
              Demands <strong>120 food packets</strong>. Has only <strong>20 on hand</strong>.
              Initial net deficit: <strong>100 packets</strong>.
            </p>
          </div>

          <div className="bg-slate-800/80 p-3 rounded-lg border border-slate-700">
            <div className="flex items-center justify-between text-sky-400 font-semibold mb-1">
              <span>2. Riverside Hub (Zone B)</span>
              <span className="text-[10px] bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded">Transfer Surplus</span>
            </div>
            <p className="text-slate-300 text-[11px]">
              Holds <strong>200 packets</strong>. 150 reserved for occupants.
              <strong> 50 packets available for transfer</strong>.
            </p>
          </div>

          <div className="bg-slate-800/80 p-3 rounded-lg border border-slate-700">
            <div className="flex items-center justify-between text-emerald-400 font-semibold mb-1">
              <span>3. Transfer & Remaining Deficit</span>
              <span className="text-[10px] bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded">Coordinator Gate</span>
            </div>
            <p className="text-slate-300 text-[11px]">
              Matches 50 packets. Transfer leaves <strong>50 packets shortage</strong> still at Shelter 1.
              Never marks delivery until coordinator approves!
            </p>
          </div>
        </div>
      </div>

      {/* Primary KPI Metrics Grid */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
          <div className="flex items-center justify-between text-slate-500 mb-1">
            <span className="text-xs font-medium">Total Requests</span>
            <FileText className="h-4 w-4 text-slate-400" />
          </div>
          <div className="text-2xl font-bold text-slate-900">{totalRequests}</div>
          <span className="text-[11px] text-slate-500">Across 3 sectors</span>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
          <div className="flex items-center justify-between text-rose-600 mb-1">
            <span className="text-xs font-medium">Critical Urgency</span>
            <AlertTriangle className="h-4 w-4 text-rose-500" />
          </div>
          <div className="text-2xl font-bold text-rose-600">{criticalNeeds}</div>
          <span className="text-[11px] text-rose-500 font-medium">Immediate intervention</span>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
          <div className="flex items-center justify-between text-slate-500 mb-1">
            <span className="text-xs font-medium">Available Stock</span>
            <Package className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="text-2xl font-bold text-slate-900">{totalAvailableStock}</div>
          <span className="text-[11px] text-emerald-600 font-medium">Unallocated units</span>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
          <div className="flex items-center justify-between text-amber-600 mb-1">
            <span className="text-xs font-medium">Deficit Shortage</span>
            <TrendingDown className="h-4 w-4 text-amber-500" />
          </div>
          <div className="text-2xl font-bold text-amber-600">{totalShortageUnits}</div>
          <span className="text-[11px] text-amber-600">Calculated gap</span>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
          <div className="flex items-center justify-between text-orange-600 mb-1">
            <span className="text-xs font-medium">Pending Approvals</span>
            <ArrowRightLeft className="h-4 w-4 text-orange-500" />
          </div>
          <div className="text-2xl font-bold text-orange-600">{pendingApprovals}</div>
          <span className="text-[11px] text-orange-600 font-medium">Awaiting coordinator</span>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
          <div className="flex items-center justify-between text-slate-500 mb-1">
            <span className="text-xs font-medium">Network Sync</span>
            <Clock className="h-4 w-4 text-slate-400" />
          </div>
          <div className="text-sm font-bold text-slate-900 mt-1">
            {effectiveOnline ? (queuedCount > 0 ? `${queuedCount} Queued` : 'All Synced') : 'Local Offline'}
          </div>
          <span className="text-[10px] text-slate-400">
            {effectiveOnline ? 'IndexedDB & Firestore' : 'Zero Data Loss Engine'}
          </span>
        </div>
      </div>

      {/* Main Two-Column View: Active Shelters & Urgent Reports */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Shelter Readiness Overview */}
        <div className="lg:col-span-2 space-y-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs p-5">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Active Sector Shelters</h3>
                <p className="text-xs text-slate-500">Real-time status and occupancy telemetry</p>
              </div>
              <button
                onClick={() => onNavigate('coordinator')}
                className="text-xs font-semibold text-orange-600 hover:text-orange-700 flex items-center gap-1 cursor-pointer"
              >
                <span>Full Control Centre</span>
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>

            <div className="space-y-3">
              {shelters.map((shelter) => {
                const sReports = reports.filter(r => r.shelterId === shelter.id);
                const sInv = inventory.filter(i => i.shelterId === shelter.id);
                const occupancyPercent = Math.min(100, Math.round((shelter.currentOccupancy / shelter.capacity) * 100));

                return (
                  <div key={shelter.id} className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/50 hover:bg-slate-50 transition">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <h4 className="text-sm font-bold text-slate-900">{shelter.name}</h4>
                          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                            shelter.status === 'operational' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                          }`}>
                            {shelter.status.toUpperCase()}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5">
                          <MapPin className="h-3 w-3 text-slate-400" />
                          <span>{shelter.location.name}</span>
                          <span>•</span>
                          <span>Contact: {shelter.contactPerson} ({shelter.contactPhone})</span>
                        </div>
                      </div>

                      <div className="text-right">
                        <div className="text-xs font-semibold text-slate-900">
                          {shelter.currentOccupancy} / {shelter.capacity} ({occupancyPercent}%)
                        </div>
                        <div className="w-24 sm:w-32 bg-slate-200 rounded-full h-1.5 mt-1 ml-auto">
                          <div
                            className={`h-1.5 rounded-full ${occupancyPercent > 90 ? 'bg-rose-500' : 'bg-orange-500'}`}
                            style={{ width: `${occupancyPercent}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Stock highlights */}
                    <div className="mt-3 pt-2.5 border-t border-slate-200/60 flex flex-wrap gap-2 text-xs">
                      {sInv.map(inv => (
                        <span key={inv.id} className="bg-white px-2 py-0.5 rounded border border-slate-200 text-slate-700 text-[11px]">
                          <strong>{inv.item}</strong>: {inv.availableQuantity} {inv.unit} available
                        </span>
                      ))}
                      {sReports.filter(r => r.urgency === 'critical').map(r => (
                        <span key={r.id} className="bg-rose-50 border border-rose-200 text-rose-700 px-2 py-0.5 rounded text-[11px] font-medium flex items-center gap-1">
                          <AlertTriangle className="h-3 w-3 text-rose-500" />
                          Needs {r.quantity} {r.unit} {r.item}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right Column: Recent Operational Activity & Audit Trail */}
        <div className="space-y-4">
          <StorageHealthIndicator />

          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs p-5">
            <h3 className="text-sm font-bold text-slate-900 mb-1">Operational Audit Trail</h3>
            <p className="text-xs text-slate-500 mb-3">
              Local IndexedDB audit log (Synced to Cloud Firestore append-only ledger when online). Local browser storage is not tamper-proof.
            </p>

            <div className="space-y-3">
              {auditLogs.length === 0 ? (
                <div className="text-center py-6 text-slate-400 text-xs">
                  No activity recorded yet.
                </div>
              ) : (
                auditLogs.map((log) => (
                  <div key={log.id} className="text-xs border-l-2 border-orange-500 pl-3 py-1">
                    <div className="flex items-center justify-between text-slate-500 text-[10px]">
                      <span className="font-semibold text-slate-700">{log.actorName}</span>
                      <div className="flex items-center gap-1.5">
                        <span className={`text-[9px] px-1.5 py-0.2 rounded font-semibold ${
                          log.remoteSynced
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-slate-100 text-slate-600 border border-slate-200'
                        }`}>
                          {log.remoteSynced ? 'Cloud Ledger' : 'Local IndexedDB'}
                        </span>
                        <span>{new Date(log.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                      </div>
                    </div>
                    <div className="font-medium text-slate-900 mt-0.5">
                      {log.action.replace(/_/g, ' ').toUpperCase()}
                    </div>
                    <div className="text-slate-500 text-[11px] truncate">
                      {JSON.stringify(log.details)}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
