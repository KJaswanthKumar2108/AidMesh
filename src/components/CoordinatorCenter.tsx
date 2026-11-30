import React, { useState } from 'react';
import { db } from '../db';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth } from '../context/AuthContext';
import { 
  generateCoordinatorBriefing, 
  type CoordinatorBriefing 
} from '../services/cloudIntelligence';
import { calculateDistanceKm } from '../services/resourceMatching';
import { isStrictPositiveQuantity } from '../lib/validation';
import { 
  ShieldAlert, 
  Sparkles, 
  MapPin, 
  Package, 
  ArrowRightLeft, 
  Layers, 
  AlertTriangle, 
  CheckCircle2, 
  Navigation,
  Compass,
  Building2,
  Users,
  ShieldCheck,
  Cloud
} from 'lucide-react';

interface CoordinatorCenterProps {
  onNavigateToAllocations: () => void;
}

export const CoordinatorCenter: React.FC<CoordinatorCenterProps> = ({ onNavigateToAllocations }) => {
  const { user } = useAuth();

  const shelters = useLiveQuery(() => db.shelters.toArray(), []) || [];
  const inventory = useLiveQuery(() => db.inventory.toArray(), []) || [];
  const reports = useLiveQuery(() => db.reports.toArray(), []) || [];
  const allocations = useLiveQuery(() => db.allocations.toArray(), []) || [];

  const [briefing, setBriefing] = useState<CoordinatorBriefing | null>(null);
  const [isGeneratingBriefing, setIsGeneratingBriefing] = useState<boolean>(false);
  const [selectedShelterId, setSelectedShelterId] = useState<string>('shelter-hope-haven');

  const [generatingMode, setGeneratingMode] = useState<'local' | 'cloud' | null>(null);

  const handleGenerateBriefing = async (forceDeterministic: boolean) => {
    setIsGeneratingBriefing(true);
    setGeneratingMode(forceDeterministic ? 'local' : 'cloud');
    try {
      const res = await generateCoordinatorBriefing(shelters, inventory, reports, {
        forceDeterministic
      });
      setBriefing(res);
    } catch (err) {
      console.error('[AidMesh] Briefing error:', err);
    } finally {
      setIsGeneratingBriefing(false);
      setGeneratingMode(null);
    }
  };

  const selectedShelter = shelters.find(s => s.id === selectedShelterId) || shelters[0];
  const selectedShelterReports = reports.filter(r => r.shelterId === selectedShelter?.id);
  const selectedShelterInventory = inventory.filter(i => i.shelterId === selectedShelter?.id);

  // Compute calculated distances from selected shelter to others
  const distanceList = shelters
    .filter(s => s.id !== selectedShelter?.id)
    .map(other => ({
      shelter: other,
      distanceKm: calculateDistanceKm(
        selectedShelter?.location.coordinates,
        other.location.coordinates
      )
    }));

  return (
    <div className="space-y-6">
      {/* Coordinator Header */}
      <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-slate-900">
              Regional Coordinator Control Centre
            </h2>
            <span className="bg-slate-900 text-white text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded">
              Command Authority
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Cross-shelter resource balancing, strategic bottleneck detection, and geographic logistics.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Local Deterministic Briefing Button */}
          <button
            onClick={() => handleGenerateBriefing(true)}
            disabled={isGeneratingBriefing}
            title="Generates multi-sector coordination synthesis locally in your browser. 0 bytes leave your device."
            className="bg-emerald-950 hover:bg-emerald-900 border border-emerald-700/60 disabled:opacity-50 text-emerald-200 font-semibold text-xs px-3.5 py-2 rounded-lg flex items-center gap-1.5 transition shadow-xs cursor-pointer"
          >
            <ShieldCheck className={`h-3.5 w-3.5 text-emerald-400 ${isGeneratingBriefing && generatingMode === 'local' ? 'animate-spin' : ''}`} />
            <span>{isGeneratingBriefing && generatingMode === 'local' ? 'Synthesizing Locally...' : 'Local Briefing (100% Private)'}</span>
          </button>

          {/* Cloud AI Briefing Button */}
          <button
            onClick={() => handleGenerateBriefing(false)}
            disabled={isGeneratingBriefing}
            title="Transmits sanitized shelter telemetry and confirmed structured needs to Gemini 2.5 Flash Cloud."
            className="bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-semibold text-xs px-3.5 py-2 rounded-lg flex items-center gap-1.5 transition shadow-xs cursor-pointer"
          >
            <Sparkles className={`h-3.5 w-3.5 text-orange-400 ${isGeneratingBriefing && generatingMode === 'cloud' ? 'animate-spin' : ''}`} />
            <span>{isGeneratingBriefing && generatingMode === 'cloud' ? 'Querying Cloud AI...' : 'Cloud AI Briefing'}</span>
          </button>

          <button
            onClick={onNavigateToAllocations}
            className="bg-orange-600 hover:bg-orange-700 text-white font-semibold text-xs px-3.5 py-2 rounded-lg flex items-center gap-1.5 transition shadow-xs cursor-pointer"
          >
            <ArrowRightLeft className="h-3.5 w-3.5" />
            <span>Manage Approvals</span>
          </button>
        </div>
      </div>

      {/* Cloud AI Strategic Intelligence Briefing Card */}
      {briefing && (
        <div className="bg-linear-to-br from-slate-900 to-slate-800 text-white p-5 rounded-xl shadow-md border border-slate-700 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-700 pb-3">
            <div className="flex items-center gap-2">
              <span className="p-1 rounded bg-orange-500/20 text-orange-400">
                <Sparkles className="h-4 w-4" />
              </span>
              <div>
                <h3 className="text-sm font-bold tracking-tight">AI Strategic Humanitarian Briefing</h3>
                <span className="text-[10px] text-slate-400 font-mono">{briefing.modelUsed}</span>
              </div>
            </div>
            <span className="text-[11px] text-slate-400">
              Generated: {new Date(briefing.generatedAt).toLocaleTimeString()}
            </span>
          </div>

          <p className="text-xs text-slate-200 leading-relaxed">
            {briefing.executiveSummary}
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs pt-1">
            <div className="bg-slate-800/80 p-3 rounded-lg border border-slate-700 space-y-1.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-rose-400 block">
                Critical Priority Zone
              </span>
              <p className="text-white font-medium">{briefing.criticalPriorityZone}</p>
              <div className="text-[11px] text-slate-300 pt-1 space-y-1">
                {briefing.operationalBottlenecks.map((b, i) => (
                  <div key={i} className="flex items-start gap-1.5">
                    <span className="text-orange-400">•</span>
                    <span>{b}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-slate-800/80 p-3 rounded-lg border border-slate-700 space-y-1.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-400 block">
                Recommended Actions (Pending Human Approval)
              </span>
              <div className="text-[11px] text-slate-300 space-y-1">
                {briefing.recommendedNextActions.map((action, i) => (
                  <div key={i} className="flex items-start gap-1.5">
                    <span className="text-emerald-400">✓</span>
                    <span>{action}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {briefing.duplicateReportsFlagged.length > 0 && (
            <div className="bg-amber-500/10 border border-amber-500/30 p-2.5 rounded-lg text-xs text-amber-200">
              <span className="font-bold">Duplicate Observations Detected:</span>{' '}
              {briefing.duplicateReportsFlagged.map(d => d.similarityReason).join('; ')}
            </div>
          )}
        </div>
      )}

      {/* Geographic Grid & Spatial Overview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Interactive Sector Selector & Coordinates */}
        <div className="lg:col-span-5 space-y-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <Compass className="h-4 w-4 text-orange-500" />
                <span>Geographic Sector Overview</span>
              </h3>
              <span className="text-[10px] text-slate-500 font-mono">Actual Coordinates</span>
            </div>

            <p className="text-xs text-slate-500">
              Select a sector to inspect supply balance, transit distances, and logistical constraints.
            </p>

            <div className="space-y-2">
              {shelters.map((shelter) => {
                const isSelected = shelter.id === selectedShelter?.id;
                const shelterNeeds = reports.filter(r => r.shelterId === shelter.id && r.urgency === 'critical');

                return (
                  <button
                    key={shelter.id}
                    onClick={() => setSelectedShelterId(shelter.id)}
                    className={`w-full text-left p-3 rounded-lg border transition cursor-pointer ${
                      isSelected
                        ? 'border-orange-500 bg-orange-50/40 shadow-xs'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="font-bold text-xs text-slate-900">{shelter.name}</div>
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                        shelter.status === 'operational' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                      }`}>
                        {shelter.status}
                      </span>
                    </div>

                    <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-1">
                      <MapPin className="h-3 w-3 text-slate-400" />
                      <span>{shelter.location.name}</span>
                    </div>

                    {shelter.location.coordinates && (
                      <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                        Lat: {shelter.location.coordinates.lat.toFixed(4)}, Lng: {shelter.location.coordinates.lng.toFixed(4)}
                      </div>
                    )}

                    {shelterNeeds.length > 0 && (
                      <div className="mt-2 text-[11px] text-rose-600 font-semibold flex items-center gap-1">
                        <AlertTriangle className="h-3 w-3" />
                        <span>{shelterNeeds.length} Critical supply deficit(s)</span>
                      </div>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Calculated Distance Matrix from Selected Shelter */}
            {selectedShelter && (
              <div className="mt-4 pt-3 border-t border-slate-200">
                <span className="text-xs font-semibold text-slate-700 block mb-2">
                  Transit Distance from {selectedShelter.name.split('(')[0]}:
                </span>
                <div className="space-y-1.5">
                  {distanceList.map(({ shelter, distanceKm }) => (
                    <div key={shelter.id} className="flex items-center justify-between text-xs p-2 bg-slate-50 rounded border border-slate-200">
                      <span className="text-slate-800 font-medium truncate max-w-xs">{shelter.name}</span>
                      <span className="font-mono font-bold text-orange-600 whitespace-nowrap ml-2">
                        {distanceKm !== null ? `${distanceKm} km` : 'Zone Route'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right: Selected Sector Supply & Demand Balance Sheet */}
        <div className="lg:col-span-7 space-y-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">{selectedShelter?.name}</h3>
                <p className="text-xs text-slate-500">
                  Occupancy: {selectedShelter?.currentOccupancy} / {selectedShelter?.capacity} ({Math.round(((selectedShelter?.currentOccupancy || 0) / (selectedShelter?.capacity || 1)) * 100)}%)
                </p>
              </div>
              <div className="text-right">
                <span className="text-xs text-slate-500 block">Contact: {selectedShelter?.contactPerson}</span>
                <span className="text-xs font-mono font-bold text-slate-800">{selectedShelter?.contactPhone}</span>
              </div>
            </div>

            {/* Inventory on Hand */}
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 mb-2">
                On-Site Inventory &amp; Transfer Availability
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {selectedShelterInventory.map((item) => (
                  <div key={item.id} className="p-3 rounded-lg border border-slate-200 bg-slate-50/70">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-900">{item.item}</span>
                      {item.isDamaged && (
                        <span className="text-[10px] bg-rose-100 text-rose-800 font-bold px-1.5 py-0.5 rounded">Damaged</span>
                      )}
                    </div>
                    <div className="text-lg font-bold text-slate-800 mt-1">
                      {item.availableQuantity} <span className="text-xs font-normal text-slate-500">{item.unit}</span>
                      <span className="text-[10px] font-medium text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded ml-2">Available</span>
                    </div>
                    <div className="text-[10px] text-slate-500 mt-1 flex flex-wrap gap-2">
                      <span>Total: <strong>{item.totalQuantity}</strong></span>
                      <span>Allocated: <strong>{item.allocatedQuantity}</strong></span>
                      {item.reservedQuantity > 0 && (
                        <span className="text-amber-700 font-semibold bg-amber-50 px-1 rounded">
                          Reserved: {item.reservedQuantity}
                        </span>
                      )}
                    </div>
                    {item.availableQuantity > 0 && selectedShelter?.id === 'shelter-riverside' && !item.isDamaged && (
                      <span className="inline-block mt-1 text-[10px] bg-emerald-100 text-emerald-800 font-semibold px-1.5 py-0.5 rounded">
                        Available for Transfer
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Outstanding Needs & Reports for this shelter */}
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 mb-2">
                Outstanding Relief Needs ({selectedShelterReports.length})
              </h4>
              {selectedShelterReports.length === 0 ? (
                <div className="text-xs text-slate-400 p-3 bg-slate-50 rounded text-center">
                  No active reports filed for this sector.
                </div>
              ) : (
                <div className="space-y-2">
                  {selectedShelterReports.map((report) => {
                    const matchingInv = selectedShelterInventory.find(i => i.item.toLowerCase() === report.item.toLowerCase());
                    const onHand = matchingInv && isStrictPositiveQuantity(matchingInv.availableQuantity) ? matchingInv.availableQuantity : 0;
                    const hasValidQty = isStrictPositiveQuantity(report.quantity) && !report.needsClarification;
                    const shortage = hasValidQty && report.quantity !== null ? Math.max(0, report.quantity - onHand) : null;

                    return (
                      <div key={report.id} className="p-3 rounded-lg border border-slate-200 bg-white flex items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-xs text-slate-900">
                              {hasValidQty ? `${report.quantity} ${report.unit} ${report.item}` : `[Unconfirmed Quantity] ${report.unit} ${report.item}`}
                            </span>
                            <span className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${
                              report.urgency === 'critical' ? 'bg-rose-100 text-rose-800' : 'bg-orange-100 text-orange-800'
                            }`}>
                              {report.urgency}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 mt-1">{report.description}</p>
                          <div className="text-[11px] text-slate-500 mt-1">
                            People affected: {typeof report.peopleAffected === 'number' && Number.isFinite(report.peopleAffected) ? report.peopleAffected : 'Unspecified'} | Reporter: {report.reporter}
                          </div>
                        </div>

                        <div className="text-right whitespace-nowrap">
                          <span className="text-[11px] text-slate-500 block">On Hand: {onHand} {report.unit}</span>
                          {shortage === null ? (
                            <span className="text-xs font-semibold text-amber-600 block">Needs Clarification</span>
                          ) : shortage > 0 ? (
                            <span className="text-xs font-bold text-rose-600 font-mono block">Shortage: -{shortage}</span>
                          ) : (
                            <span className="text-xs font-bold text-emerald-600 block">Covered</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
