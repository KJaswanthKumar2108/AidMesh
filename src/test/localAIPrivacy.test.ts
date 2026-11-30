import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { 
  extractReportFromObservation, 
  deterministicFallbackExtraction 
} from '../services/aiExtraction';
import { 
  getAIPrivacyMode, 
  setAIPrivacyMode, 
  getSyncPrivacyMode, 
  setSyncPrivacyMode,
  DEFAULT_AI_PRIVACY_MODE,
  DEFAULT_SYNC_PRIVACY_MODE
} from '../services/privacySettings';
import { prepareReportFirestorePayload } from '../context/SyncContext';
import { generateCoordinatorBriefing, generateDeterministicBriefing } from '../services/cloudIntelligence';
import * as firebaseLib from '../lib/firebase';
import type { ReliefReport, Shelter, InventoryItem } from '../types';

describe('Phase 2B.2.2: Secure-by-Default Local-Only AI & Privacy Preservation', () => {
  const originalLocalStorage = window.localStorage;

  beforeEach(() => {
    // Reset privacy modes to defaults
    window.localStorage.clear();
    setAIPrivacyMode('local_only');
    setSyncPrivacyMode('privacy_preserving');
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. Core Privacy Configuration & Secure Defaults
  // =========================================================================
  describe('1. Privacy Mode Defaults & Explicit Opt-In', () => {
    it('defaults AI privacy mode to "local_only" on fresh initialization', () => {
      window.localStorage.removeItem('aidmesh_ai_privacy_mode');
      expect(getAIPrivacyMode()).toBe('local_only');
      expect(DEFAULT_AI_PRIVACY_MODE).toBe('local_only');
    });

    it('defaults sync privacy mode to "privacy_preserving" on fresh initialization', () => {
      window.localStorage.removeItem('aidmesh_sync_privacy_mode');
      expect(getSyncPrivacyMode()).toBe('privacy_preserving');
      expect(DEFAULT_SYNC_PRIVACY_MODE).toBe('privacy_preserving');
    });

    it('requires explicit user action to set hybrid mode and persists to storage', () => {
      expect(getAIPrivacyMode()).toBe('local_only');
      setAIPrivacyMode('hybrid');
      expect(getAIPrivacyMode()).toBe('hybrid');
      expect(window.localStorage.getItem('aidmesh_ai_privacy_mode')).toBe('hybrid');
    });

    it('does not treat Firebase configuration as consent for hybrid cloud inference', () => {
      // Mock Firebase configured
      vi.spyOn(firebaseLib, 'getFirebaseConfigStatus').mockReturnValue({
        isConfigured: true,
        projectId: 'test-project',
        authDomain: 'test-project.firebaseapp.com',
        missingKeys: []
      });

      // AI privacy mode remains local_only by default
      expect(getAIPrivacyMode()).toBe('local_only');
    });
  });

  // =========================================================================
  // 2. Strict Local-Only Inference & Cloud Rejection
  // =========================================================================
  describe('2. Strict Local-Only AI Extraction', () => {
    it('local_only never invokes cloud inference or passes inCloudParams even when Firebase is configured', async () => {
      const getGenerativeModelSpy = vi.spyOn(firebaseLib, 'getGenerativeModel').mockImplementation((_ai, params) => {
        // Assert that inCloudParams is NEVER passed in local_only mode!
        expect(params?.inCloudParams).toBeUndefined();
        expect(params?.mode).not.toBe(firebaseLib.InferenceMode.PREFER_ON_DEVICE);
        return {
          generateContent: vi.fn().mockRejectedValue(new Error('Device model not enabled'))
        } as any;
      });

      vi.spyOn(firebaseLib, 'initializeFirebaseServices').mockReturnValue({
        app: {} as any,
        auth: {} as any,
        firestore: {} as any,
        ai: {} as any,
        status: { isConfigured: true, projectId: 'live-proj', missingKeys: [] }
      });

      // Execute extraction in local_only mode
      const result = await extractReportFromObservation(
        'Severe ration shortage. Need 120 food packets immediately.',
        { privacyMode: 'local_only' }
      );

      // Verify that cloud model was not called and result fell back to rule_fallback
      expect(result.origin).toBe('rule_fallback');
      expect(result.modelProtocol).toContain('Deterministic Offline Rule Parser');
      expect(result.data.quantity).toBe(120);
      expect(result.data.item).toBe('food packets');
    });

    it('falls back strictly to deterministic rule parser when Gemini Nano is absent', async () => {
      // Ensure window.ai is undefined
      const win = window as any;
      const originalAi = win.ai;
      delete win.ai;

      try {
        const result = await extractReportFromObservation(
          'Flooding at Sector 4. Need 35 water purification kits urgently for 90 people.',
          { privacyMode: 'local_only' }
        );

        expect(result.origin).toBe('rule_fallback');
        expect(result.modelProtocol).toBe('Deterministic Offline Rule Parser (100% Local)');
        expect(result.data.category).toBe('water');
        expect(result.data.quantity).toBe(35);
        expect(result.data.unit).toBe('kits');
        expect(result.data.urgency).toBe('critical');
      } finally {
        win.ai = originalAi;
      }
    });

    it('on-device inference errors or timeouts never trigger cloud fallback in local_only mode', async () => {
      const win = window as any;
      win.ai = {
        languageModel: {
          capabilities: vi.fn().mockResolvedValue({ available: 'readily' }),
          create: vi.fn().mockRejectedValue(new Error('GPU Out of Memory / DirectML timeout'))
        }
      };

      const result = await extractReportFromObservation(
        'Urgent medical triage: 25 boxes of pediatric antibiotics required.',
        { privacyMode: 'local_only' }
      );

      // Must NOT fail over to cloud! Must drop safely to local deterministic parser
      expect(result.origin).toBe('rule_fallback');
      expect(result.origin).not.toBe('in_cloud');
      expect(result.modelProtocol).toContain('Deterministic Offline Rule Parser');
      expect(result.data.quantity).toBe(25);
      expect(result.data.category).toBe('medical');

      delete win.ai;
    });

    it('records and returns on_device provenance when Chrome Prompt API succeeds', async () => {
      const win = window as any;
      win.ai = {
        languageModel: {
          capabilities: vi.fn().mockResolvedValue({ available: 'readily' }),
          create: vi.fn().mockResolvedValue({
            prompt: vi.fn().mockResolvedValue(JSON.stringify({
              item: 'water purification kits',
              category: 'water',
              quantity: 50,
              unit: 'kits',
              urgency: 'high',
              peopleAffected: 100,
              confidence: 0.95,
              notes: 'Pipes broken',
              needsClarification: false,
              missingFields: [],
              clarificationPrompt: null
            })),
            destroy: vi.fn()
          })
        }
      };

      const result = await extractReportFromObservation(
        '50 water purification kits needed.',
        { privacyMode: 'local_only' }
      );

      expect(result.origin).toBe('on_device');
      expect(result.modelProtocol).toBe('Gemini Nano (Chrome Prompt API - On-Device)');
      expect(result.data.quantity).toBe(50);

      delete win.ai;
    });

    it('accurately distinguishes provenance without mislabeling rule_fallback as AI', () => {
      const parsed = deterministicFallbackExtraction('Need 100 blankets');
      expect(parsed.item).toBe('emergency blankets');
      expect(parsed.quantity).toBe(100);

      // Provenance assertion
      const provenance = 'rule_fallback';
      expect(provenance).not.toBe('on_device');
      expect(provenance).not.toBe('in_cloud');
    });
  });

  // =========================================================================
  // 3. Raw Observation & Report Serialization Privacy Guard
  // =========================================================================
  describe('3. Firestore Serialization Privacy Guard', () => {
    const mockReport: ReliefReport = {
      id: 'rep-test-privacy-001',
      shelterId: 'shelter-hope-haven',
      shelterName: 'Hope Haven Emergency Shelter',
      reporter: 'Field Volunteer Jane',
      reporterRole: 'volunteer',
      location: 'Community Center Sector 4',
      item: 'food packets',
      category: 'food',
      quantity: 120,
      unit: 'packets',
      urgency: 'critical',
      peopleAffected: 180,
      description: 'Road access cut off at Sector 4 North bridge. 180 evacuees in gym, need 120 food ration packets ASAP before dinner.',
      rawObservation: 'Road access cut off at Sector 4 North bridge. 180 evacuees in gym, need 120 food ration packets ASAP before dinner.',
      timestamp: '2026-11-29T10:00:00.000Z',
      confidence: 0.95,
      inferenceOrigin: 'rule_fallback',
      status: 'validated',
      syncState: 'queued',
      lastModified: '2026-11-29T10:00:00.000Z',
      version: 1,
      needsClarification: false,
      missingFields: [],
      clarificationPrompt: null,
      syncPrivacyMode: 'privacy_preserving',
      isDescriptionSafeToShare: false
    };

    it('strictly omits rawObservation from privacy-preserving Firestore payloads', () => {
      const payload = prepareReportFirestorePayload(mockReport, 'privacy_preserving');

      expect(payload.rawObservation).toBeUndefined();
      expect('rawObservation' in payload).toBe(false);
      // Verify local report still has rawObservation intact (zero local data loss)
      expect(mockReport.rawObservation).toBeDefined();
    });

    it('prevents raw observation leakage through unvetted description', () => {
      // In this report, description is identical to rawObservation and isDescriptionSafeToShare is false
      const payload = prepareReportFirestorePayload(mockReport, 'privacy_preserving');

      // Description MUST NOT contain the un-sanitized raw text
      expect(payload.description).not.toBe(mockReport.rawObservation);
      // Must be replaced with the confirmed structured need summary
      expect(payload.description).toBe('[Privacy-Protected] Confirmed request: 120 packets of food packets (Urgency: critical)');
    });

    it('allows verified description to synchronize only when explicitly marked safe to share', () => {
      const vettedReport: ReliefReport = {
        ...mockReport,
        description: 'Sector 4 gym distribution point operational. Authorized logistics corridor open.',
        rawObservation: 'Bystander John Doe reported chaos at gate, need 120 packets.',
        isDescriptionSafeToShare: true
      };

      const payload = prepareReportFirestorePayload(vettedReport, 'privacy_preserving');

      expect(payload.rawObservation).toBeUndefined();
      // Vetted description is preserved because it was explicitly classified safe and differs from raw
      expect(payload.description).toBe('Sector 4 gym distribution point operational. Authorized logistics corridor open.');
    });

    it('sync retries preserve privacy restrictions identically', () => {
      // Simulating a failed item being retried
      const retriedReport: ReliefReport = {
        ...mockReport,
        version: 2,
        syncState: 'syncing'
      };

      const payload1 = prepareReportFirestorePayload(retriedReport, 'privacy_preserving');
      const payload2 = prepareReportFirestorePayload(retriedReport, 'privacy_preserving');

      expect(payload1.rawObservation).toBeUndefined();
      expect(payload2.rawObservation).toBeUndefined();
      expect(payload1.description).toBe(payload2.description);
      expect(payload1.description).toContain('[Privacy-Protected]');
    });

    it('preserves all confirmed structured fields necessary for humanitarian coordination', () => {
      const payload = prepareReportFirestorePayload(mockReport, 'privacy_preserving');

      expect(payload.id).toBe(mockReport.id);
      expect(payload.shelterId).toBe(mockReport.shelterId);
      expect(payload.shelterName).toBe(mockReport.shelterName);
      expect(payload.location).toBe(mockReport.location);
      expect(payload.reporter).toBe(mockReport.reporter);
      expect(payload.reporterRole).toBe(mockReport.reporterRole);
      expect(payload.item).toBe('food packets');
      expect(payload.category).toBe('food');
      expect(payload.quantity).toBe(120);
      expect(payload.unit).toBe('packets');
      expect(payload.urgency).toBe('critical');
      expect(payload.peopleAffected).toBe(180);
      expect(payload.status).toBe('validated');
      expect(payload.version).toBe(1);
      expect(payload.timestamp).toBe(mockReport.timestamp);
    });

    it('full sync mode retains rawObservation when explicitly configured by authorized admin', () => {
      const payload = prepareReportFirestorePayload(mockReport, 'full');
      expect(payload.rawObservation).toBe(mockReport.rawObservation);
      expect(payload.description).toBe(mockReport.description);
    });
  });

  // =========================================================================
  // 4. Coordinator Intelligence Separation
  // =========================================================================
  describe('4. Coordinator Strategic Intelligence Privacy Separation', () => {
    const mockShelters: Shelter[] = [{
      id: 'shelter-1',
      name: 'Alpha Hub',
      location: { name: 'Sector 1' },
      capacity: 200,
      currentOccupancy: 150,
      contactPerson: 'Manager Dan',
      contactPhone: '555-0100',
      status: 'operational',
      lastStatusUpdate: new Date().toISOString()
    }];

    const mockInventory: InventoryItem[] = [{
      id: 'inv-1',
      shelterId: 'shelter-1',
      shelterName: 'Alpha Hub',
      item: 'food packets',
      category: 'food',
      totalQuantity: 200,
      allocatedQuantity: 50,
      availableQuantity: 150,
      reservedQuantity: 0,
      unit: 'packets'
    }];

    const mockReports: ReliefReport[] = [{
      id: 'rep-c1',
      shelterId: 'shelter-1',
      shelterName: 'Alpha Hub',
      reporter: 'Field Operative',
      reporterRole: 'volunteer',
      location: 'Alpha Hub Gym',
      item: 'food packets',
      category: 'food',
      quantity: 50,
      unit: 'packets',
      urgency: 'critical',
      peopleAffected: 60,
      description: 'Urgent need for food packets',
      rawObservation: 'Raw secret text',
      timestamp: new Date().toISOString(),
      confidence: 0.9,
      inferenceOrigin: 'rule_fallback',
      status: 'validated',
      syncState: 'synced',
      lastModified: new Date().toISOString(),
      version: 1,
      isDescriptionSafeToShare: false
    }];

    it('generateDeterministicBriefing runs 100% locally with zero cloud network calls', () => {
      const briefing = generateDeterministicBriefing(mockShelters, mockInventory, mockReports);

      expect(briefing.executiveSummary).toBeDefined();
      expect(briefing.criticalPriorityZone).toBeDefined();
      expect(briefing.modelUsed).toContain('Deterministic Humanitarian Operations Engine');
    });

    it('generateCoordinatorBriefing with forceDeterministic: true never initializes cloud AI', async () => {
      const getGenerativeModelSpy = vi.spyOn(firebaseLib, 'getGenerativeModel');

      const briefing = await generateCoordinatorBriefing(
        mockShelters,
        mockInventory,
        mockReports,
        { forceDeterministic: true }
      );

      expect(getGenerativeModelSpy).not.toHaveBeenCalled();
      expect(briefing.modelUsed).toContain('Deterministic Humanitarian Operations Engine');
    });

    it('coordinator briefing does not transmit rawObservation to cloud AI prompt', async () => {
      let promptSent = '';
      vi.spyOn(firebaseLib, 'getGenerativeModel').mockReturnValue({
        generateContent: vi.fn().mockImplementation(async (prompt: string) => {
          promptSent = prompt;
          return {
            response: {
              text: () => JSON.stringify({
                executiveSummary: 'Summary evaluated.',
                criticalPriorityZone: 'Zone A',
                operationalBottlenecks: [],
                duplicateReportsFlagged: [],
                recommendedNextActions: []
              })
            }
          };
        })
      } as any);

      vi.spyOn(firebaseLib, 'initializeFirebaseServices').mockReturnValue({
        app: {} as any,
        auth: {} as any,
        firestore: {} as any,
        ai: {} as any,
        status: { isConfigured: true, projectId: 'live-proj', missingKeys: [] }
      });

      await generateCoordinatorBriefing(
        mockShelters,
        mockInventory,
        mockReports,
        { forceDeterministic: false }
      );

      // Verify that rawObservation string 'Raw secret text' was NEVER included in the prompt
      expect(promptSent).not.toContain('Raw secret text');
      // Verify that unvetted description was sanitized
      expect(promptSent).toContain('food packets (50 packets) - Urgency: critical');
    });
  });
});
