import React, { useState } from 'react';
import { db } from '../db';
import { useLiveQuery } from 'dexie-react-hooks';
import type { ReliefReport, Allocation, ItemCategory, UrgencyLevel } from '../types';
import { isStrictPositiveQuantity } from '../lib/validation';
import { 
  Download, 
  BarChart3, 
  PieChart, 
  FileSpreadsheet, 
  ShieldCheck, 
  AlertCircle,
  Package,
  Layers
} from 'lucide-react';

export const AnalyticsReports: React.FC = () => {
  const reports = useLiveQuery(() => db.reports.toArray(), []) || [];
  const inventory = useLiveQuery(() => db.inventory.toArray(), []) || [];
  const allocations = useLiveQuery(() => db.allocations.toArray(), []) || [];
  const shelters = useLiveQuery(() => db.shelters.toArray(), []) || [];

  // Group metrics
  const categoryCounts: Record<ItemCategory, number> = {
    food: 0,
    water: 0,
    medical: 0,
    shelter: 0,
    sanitation: 0,
    power: 0,
    logistics: 0
  };

  const urgencyCounts: Record<UrgencyLevel, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0
  };

  const shelterDemand: Record<string, number> = {};

  reports.forEach(r => {
    const safeQty = isStrictPositiveQuantity(r.quantity) && !r.needsClarification ? r.quantity : 0;
    if (categoryCounts[r.category] !== undefined) {
      categoryCounts[r.category] += safeQty;
    }
    if (urgencyCounts[r.urgency] !== undefined) {
      urgencyCounts[r.urgency]++;
    }
    shelterDemand[r.shelterName] = (shelterDemand[r.shelterName] || 0) + safeQty;
  });

  // Export Reports CSV
  const handleExportReportsCSV = () => {
    const headers = [
      'Report ID',
      'Shelter ID',
      'Shelter Name',
      'Item',
      'Category',
      'Quantity',
      'Unit',
      'Urgency',
      'People Affected',
      'Status',
      'Sync State',
      'Inference Origin',
      'Confidence',
      'Timestamp',
      'Is Demo Data'
    ];

    const rows = reports.map(r => [
      `"${r.id}"`,
      `"${r.shelterId}"`,
      `"${r.shelterName.replace(/"/g, '""')}"`,
      `"${r.item.replace(/"/g, '""')}"`,
      `"${r.category}"`,
      isStrictPositiveQuantity(r.quantity) ? r.quantity : '',
      `"${r.unit}"`,
      `"${r.urgency}"`,
      typeof r.peopleAffected === 'number' && Number.isFinite(r.peopleAffected) ? r.peopleAffected : '',
      `"${r.status}"`,
      `"${r.syncState}"`,
      `"${r.inferenceOrigin}"`,
      r.confidence,
      `"${r.timestamp}"`,
      r.isSeededDemo ? 'YES' : 'NO'
    ]);

    const csvContent = 'data:text/csv;charset=utf-8,' + 
      [headers.join(','), ...rows.map(e => e.join(','))].join('\n');

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `aidmesh_reports_export_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Export Allocations CSV
  const handleExportAllocationsCSV = () => {
    const headers = [
      'Allocation ID',
      'Source Shelter',
      'Target Shelter',
      'Item',
      'Category',
      'Quantity',
      'Unit',
      'Status',
      'Is Recommendation',
      'Proposed By',
      'Approved By',
      'Dispatched By',
      'Received By',
      'Created At',
      'Updated At'
    ];

    const rows = allocations.map(a => [
      `"${a.id}"`,
      `"${a.sourceShelterName.replace(/"/g, '""')}"`,
      `"${a.targetShelterName.replace(/"/g, '""')}"`,
      `"${a.item.replace(/"/g, '""')}"`,
      `"${a.category}"`,
      isStrictPositiveQuantity(a.quantity) ? a.quantity : '',
      `"${a.unit}"`,
      `"${a.status}"`,
      a.isRecommendation ? 'YES' : 'NO',
      `"${a.proposedBy}"`,
      `"${a.approvedBy || ''}"`,
      `"${a.dispatchedBy || ''}"`,
      `"${a.receivedBy || ''}"`,
      `"${a.createdAt}"`,
      `"${a.updatedAt}"`
    ]);

    const csvContent = 'data:text/csv;charset=utf-8,' + 
      [headers.join(','), ...rows.map(e => e.join(','))].join('\n');

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `aidmesh_allocations_export_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-slate-900">
              Humanitarian Analytics &amp; Inter-Agency Reporting
            </h2>
            <span className="bg-slate-100 text-slate-700 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded">
              Module 11
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Operational distribution curves, deficit aggregates, and UN OCHA / WHO compatible CSV exports.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleExportReportsCSV}
            className="bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs px-3.5 py-2 rounded-lg flex items-center gap-1.5 transition shadow-xs cursor-pointer"
          >
            <Download className="h-3.5 w-3.5 text-orange-400" />
            <span>Export Reports CSV</span>
          </button>

          <button
            onClick={handleExportAllocationsCSV}
            className="bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 font-semibold text-xs px-3.5 py-2 rounded-lg flex items-center gap-1.5 transition shadow-xs cursor-pointer"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-slate-600" />
            <span>Export Allocations CSV</span>
          </button>
        </div>
      </div>

      {/* Synthetic Demo Data Label Banner */}
      <div className="bg-slate-100 border border-slate-200 p-3.5 rounded-xl text-xs text-slate-700 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>
            <strong>Data Disclosure:</strong> Synthetic demonstration dataset is active for the Google #BuildHybridAI 2026 hackathon.
            Seeded records are explicitly tagged <code className="bg-white px-1.5 py-0.5 rounded border border-slate-300 font-mono text-[10px]">isSeededDemo: true</code> in all schemas and exports.
          </span>
        </div>
      </div>

      {/* Visual Aggregations Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Category Breakdown */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-2xs p-5 space-y-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
            <Package className="h-4 w-4 text-orange-500" />
            <span>Demand Units by Category</span>
          </h3>

          <div className="space-y-2.5 pt-2">
            {(Object.entries(categoryCounts) as [ItemCategory, number][]).map(([cat, qty]) => {
              const max = Math.max(1, ...Object.values(categoryCounts));
              const pct = Math.round((qty / max) * 100);

              return (
                <div key={cat} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="capitalize font-semibold text-slate-700">{cat}</span>
                    <span className="font-mono text-slate-900 font-bold">{qty} units</span>
                  </div>
                  <div className="w-full bg-slate-100 rounded-full h-1.5">
                    <div
                      className="bg-orange-500 h-1.5 rounded-full transition-all duration-500"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Urgency Distribution */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-2xs p-5 space-y-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
            <AlertCircle className="h-4 w-4 text-rose-500" />
            <span>Report Frequency by Urgency</span>
          </h3>

          <div className="space-y-3 pt-2">
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 flex items-center justify-between">
              <div>
                <span className="text-xs font-bold text-rose-900 block">Critical Urgency</span>
                <span className="text-[10px] text-rose-700">Immediate threat / &lt; 6 hr exhaustion</span>
              </div>
              <span className="text-xl font-bold font-mono text-rose-700">{urgencyCounts.critical}</span>
            </div>

            <div className="p-3 rounded-lg bg-orange-50 border border-orange-200 flex items-center justify-between">
              <div>
                <span className="text-xs font-bold text-orange-900 block">High Urgency</span>
                <span className="text-[10px] text-orange-700">Depletion in &lt; 24 hours</span>
              </div>
              <span className="text-xl font-bold font-mono text-orange-700">{urgencyCounts.high}</span>
            </div>

            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between">
              <div>
                <span className="text-xs font-bold text-slate-800 block">Medium &amp; Low</span>
                <span className="text-[10px] text-slate-500">Standard buffer replenishment</span>
              </div>
              <span className="text-xl font-bold font-mono text-slate-700">{urgencyCounts.medium + urgencyCounts.low}</span>
            </div>
          </div>
        </div>

        {/* Sector Demand Distribution */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-2xs p-5 space-y-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
            <Layers className="h-4 w-4 text-sky-500" />
            <span>Total Units Demanded per Sector</span>
          </h3>

          <div className="space-y-2 pt-2">
            {Object.entries(shelterDemand).map(([name, count]) => (
              <div key={name} className="p-3 rounded-lg border border-slate-200 bg-slate-50/50">
                <div className="text-xs font-bold text-slate-900 truncate">{name}</div>
                <div className="flex items-center justify-between mt-1">
                  <span className="text-[11px] text-slate-500">Total Requested:</span>
                  <span className="text-sm font-mono font-bold text-orange-600">{count} units</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
