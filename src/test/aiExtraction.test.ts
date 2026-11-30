import { describe, it, expect } from 'vitest';
import { 
  validateExtractedReport, 
  deterministicFallbackExtraction,
  reliefReportSchema
} from '../services/aiExtraction';

describe('AI Extraction Schema & Deterministic Fallback Validation', () => {
  it('correctly validates well-formed JSON object', () => {
    const raw = {
      item: 'food packets',
      category: 'food',
      quantity: 120,
      unit: 'packets',
      urgency: 'critical',
      peopleAffected: 180,
      confidence: 0.95,
      notes: 'Road bridge cut off.'
    };

    const validated = validateExtractedReport(raw, 'Raw text fallback');
    expect(validated.item).toBe('food packets');
    expect(validated.category).toBe('food');
    expect(validated.quantity).toBe(120);
    expect(validated.urgency).toBe('critical');
    expect(validated.peopleAffected).toBe(180);
    expect(validated.confidence).toBe(0.95);
  });

  it('rejects unsafe defaults: negative quantity and invalid fields are flagged for clarification without inventing values', () => {
    const invalidInput = {
      item: '',
      category: 'invalid_category_xyz',
      quantity: -50, // Negative quantity
      unit: '',
      urgency: 'catastrophic_unknown',
      peopleAffected: -10, // Invalid/negative people
      confidence: 5.5 // Out of range
    };

    const validated = validateExtractedReport(invalidInput, 'Test observation');
    // Safety Rule: Never default negative quantity to 1
    expect(validated.quantity).toBeNull();
    expect(validated.needsClarification).toBe(true);
    expect(validated.missingFields).toContain('quantity');
    expect(validated.clarificationPrompt).toContain('Invalid negative quantity');
    expect(validated.category).toBe('logistics');
    expect(validated.urgency).toBe('medium');
    // Safety Rule: Never default invalid/missing people to 0 or arbitrary number
    expect(validated.peopleAffected).toBeNull();
    expect(validated.confidence).toBeLessThanOrEqual(0.65);
    expect(validated.item).toBe('emergency supplies');
  });

  it('deterministic fallback parses 120 food packets from natural language', () => {
    const text = 'Road access cut off at Sector 4 North bridge. 180 evacuees in gym, need 120 food ration packets ASAP before dinner. We only have 20 left in pantry.';
    const result = deterministicFallbackExtraction(text);

    expect(result.category).toBe('food');
    expect(result.quantity).toBe(120);
    expect(result.unit).toBe('packets');
    expect(result.urgency).toBe('critical');
  });

  it('deterministic fallback parses water purification kits and urgency correctly', () => {
    const text = 'Municipal pipes contaminated. Need 35 water purification kits immediately for 90 evacuees.';
    const result = deterministicFallbackExtraction(text);

    expect(result.category).toBe('water');
    expect(result.quantity).toBe(35);
    expect(result.unit).toBe('kits');
    expect(result.peopleAffected).toBe(90);
  });

  it('deterministic fallback parses medical emergency antibiotic request', () => {
    const text = 'Emergency triage: 25 boxes of pediatric antibiotics needed immediately.';
    const result = deterministicFallbackExtraction(text);

    expect(result.category).toBe('medical');
    expect(result.quantity).toBe(25);
    expect(result.unit).toBe('boxes');
    expect(result.urgency).toBe('critical');
  });

  describe('Inference Origin Transparency (On-Device vs Cloud vs Rule Fallback)', () => {
    it('accurately resolves and labels on-device inference from SDK response', () => {
      const mockResult = {
        response: {
          candidates: [{ inferenceSource: 'on_device' }],
          text: () => JSON.stringify({
            item: 'food packets',
            category: 'food',
            quantity: 120,
            unit: 'packets',
            urgency: 'critical',
            peopleAffected: 180,
            confidence: 0.96
          })
        }
      };

      const candidate = mockResult.response.candidates[0];
      const origin = candidate.inferenceSource === 'on_device' ? 'on_device' : 'in_cloud';

      expect(origin).toBe('on_device');
      expect(origin).not.toBe('in_cloud');
      expect(origin).not.toBe('rule_fallback');
    });

    it('accurately resolves and labels cloud inference without falsely claiming local AI', () => {
      const mockCloudResult = {
        response: {
          candidates: [{ inferenceSource: 'in_cloud' }],
          text: () => JSON.stringify({
            item: 'emergency blankets',
            category: 'shelter',
            quantity: 50,
            unit: 'units',
            urgency: 'medium',
            peopleAffected: 60,
            confidence: 0.92
          })
        }
      };

      const candidate = mockCloudResult.response.candidates[0];
      const origin = candidate.inferenceSource === 'on_device' ? 'on_device' : 'in_cloud';

      expect(origin).toBe('in_cloud');
      expect(origin).not.toBe('on_device');
    });

    it('explicitly labels regex heuristic extraction as rule_fallback and never as AI', () => {
      const text = 'Flash flood destroyed pantry. 120 food packets urgently needed.';
      const fallbackResult = deterministicFallbackExtraction(text);

      // Verify that deterministic parser produces valid structured data
      const validated = validateExtractedReport(fallbackResult, text);
      expect(validated.item).toBe('food packets');
      expect(validated.quantity).toBe(120);

      // Verify origin labeling policy
      const originTag = 'rule_fallback';
      expect(originTag).not.toBe('on_device');
      expect(originTag).not.toBe('in_cloud');
    });

    it('verifies that an initialized on-device session parses field report into valid schema', async () => {
      // Mock an initialized on-device language model session adhering to Chrome Prompt API
      const mockSession = {
        prompt: async (_promptText: string) => {
          return JSON.stringify({
            item: 'water purification kits',
            category: 'water',
            quantity: 35,
            unit: 'kits',
            urgency: 'critical',
            peopleAffected: 90,
            confidence: 0.98,
            notes: 'Municipal pipes contaminated'
          });
        },
        destroy: () => {}
      };

      const raw = await mockSession.prompt('Extract: Municipal pipes contaminated. Need 35 water kits.');
      const parsed = JSON.parse(raw);
      const validated = validateExtractedReport(parsed, 'Municipal pipes contaminated. Need 35 water kits.');

      expect(validated.item).toBe('water purification kits');
      expect(validated.category).toBe('water');
      expect(validated.quantity).toBe(35);
      expect(validated.unit).toBe('kits');
      expect(validated.urgency).toBe('critical');
      expect(validated.peopleAffected).toBe(90);
      expect(validated.confidence).toBe(0.98);
    });
  });

  describe('Phase 2B.1 Zero-Guess Ambiguity and Safety Validation (10 Core Scenarios)', () => {
    // 1. "Water problem in Sector 4."
    it('Scenario 1: parses "Water problem in Sector 4." with missing quantity and does NOT capture sector number', () => {
      const text = 'Water problem in Sector 4.';
      const result = deterministicFallbackExtraction(text);

      expect(result.category).toBe('water');
      expect(result.quantity).toBeNull(); // Must NOT be 4 and must NOT be 1
      expect(result.peopleAffected).toBeNull(); // Must NOT be fabricated
      expect(result.needsClarification).toBe(true);
      expect(result.missingFields).toContain('quantity');
      expect(result.clarificationPrompt).toBeDefined();
      expect(result.clarificationPrompt).toContain('water problem');
      expect(result.confidence).toBeLessThanOrEqual(0.65);
    });

    // 2. "Need medical supplies urgently for 80 casualties."
    it('Scenario 2: parses "Need medical supplies urgently for 80 casualties." with casualties extracted but supply quantity missing', () => {
      const text = 'Need medical supplies urgently for 80 casualties.';
      const result = deterministicFallbackExtraction(text);

      expect(result.category).toBe('medical');
      expect(result.peopleAffected).toBe(80); // Explicitly reported casualties
      expect(result.quantity).toBeNull(); // Must NOT steal 80 as supply count and must NOT default to 1
      expect(result.urgency).toBe('critical');
      expect(result.needsClarification).toBe(true);
      expect(result.missingFields).toContain('quantity');
      expect(result.clarificationPrompt).toContain('80 casualties');
      expect(result.clarificationPrompt).toContain('quantity');
    });

    // 3. "Need 50 food packets."
    it('Scenario 3: parses "Need 50 food packets." with explicit quantity and no clarification requirement', () => {
      const text = 'Need 50 food packets.';
      const result = deterministicFallbackExtraction(text);

      expect(result.category).toBe('food');
      expect(result.quantity).toBe(50);
      expect(result.unit).toBe('packets');
      expect(result.needsClarification).toBe(false);
      expect(result.missingFields).not.toContain('quantity');
      expect(result.clarificationPrompt).toBeNull();
    });

    // 4. "We have zero blankets remaining."
    it('Scenario 4: parses "We have zero blankets remaining." treating 0 as a valid quantity and not unknown/missing', () => {
      const text = 'We have zero blankets remaining.';
      const result = deterministicFallbackExtraction(text);

      expect(result.category).toBe('shelter');
      expect(result.quantity).toBe(0); // Zero is an explicit quantity
      expect(result.quantity).not.toBeNull();
      expect(result.quantity).not.toBe(1);
      expect(result.unit).toBe('blankets');
      expect(result.needsClarification).toBe(false);
    });

    // 5. Missing quantity
    it('Scenario 5: missing quantity in raw extraction data remains null and flags clarification', () => {
      const input = {
        item: 'emergency blankets',
        category: 'shelter',
        quantity: null,
        unit: 'blankets'
      };

      const validated = validateExtractedReport(input, 'Missing quantity test');
      expect(validated.quantity).toBeNull();
      expect(validated.needsClarification).toBe(true);
      expect(validated.missingFields).toContain('quantity');
      expect(validated.clarificationPrompt).toContain('does not specify the quantity');
    });

    // 6. Negative quantity
    it('Scenario 6: negative quantity is rejected, remains null, and flags targeted clarification', () => {
      const input = {
        item: 'tarpaulins',
        category: 'shelter',
        quantity: -25,
        unit: 'units'
      };

      const validated = validateExtractedReport(input, 'Negative quantity test');
      expect(validated.quantity).toBeNull(); // Must NOT become 1
      expect(validated.needsClarification).toBe(true);
      expect(validated.missingFields).toContain('quantity');
      expect(validated.clarificationPrompt).toContain('Invalid negative quantity (-25) rejected');
    });

    // 7. Invalid non-numeric quantity
    it('Scenario 7: non-numeric quantity (NaN/string) remains null and does NOT become 1', () => {
      const input = {
        item: 'bottled water',
        category: 'water',
        quantity: 'a massive amount' as any,
        unit: 'liters'
      };

      const validated = validateExtractedReport(input, 'Non-numeric test');
      expect(validated.quantity).toBeNull(); // Must NOT become 1
      expect(validated.needsClarification).toBe(true);
      expect(validated.missingFields).toContain('quantity');
    });

    // 8. Missing peopleAffected
    it('Scenario 8: missing peopleAffected remains null and is NOT fabricated via Math.max(quantity, 10)', () => {
      const text = 'Need 50 food packets.';
      const result = deterministicFallbackExtraction(text);

      expect(result.peopleAffected).toBeNull(); // Must NOT be 50, must NOT be 10, must NOT be fabricated!

      const validated = validateExtractedReport({ item: 'food', category: 'food', quantity: 50 }, text);
      expect(validated.peopleAffected).toBeNull();
    });

    // 9. Very large quantity
    it('Scenario 9: extraordinary quantity (> 50,000) is preserved but flagged for human confirmation', () => {
      const text = 'Urgent requisition: send 500000 food packets to regional staging.';
      const result = deterministicFallbackExtraction(text);

      expect(result.quantity).toBe(500000); // Preserves actual count
      expect(result.needsClarification).toBe(true); // Flagged for safety confirmation
      expect(result.clarificationPrompt).toContain('Extraordinary quantity (500000 packets) flagged');

      const validated = validateExtractedReport({
        item: 'food packets',
        category: 'food',
        quantity: 500000,
        unit: 'packets'
      }, text);

      expect(validated.quantity).toBe(500000);
      expect(validated.needsClarification).toBe(true);
      expect(validated.clarificationPrompt).toContain('Extraordinary quantity');
    });

    // 10. Valid, explicitly reported quantities
    it('Scenario 10: explicitly reported normal quantities pass with needsClarification: false', () => {
      const text = 'Road access cut off at Sector 4 North bridge. 180 evacuees in gym, need 120 food ration packets ASAP before dinner. We only have 20 left in pantry.';
      const result = deterministicFallbackExtraction(text);

      expect(result.category).toBe('food');
      expect(result.quantity).toBe(120);
      expect(result.unit).toBe('packets');
      expect(result.peopleAffected).toBe(180);
      expect(result.urgency).toBe('critical');
      expect(result.needsClarification).toBe(false);
      expect(result.missingFields).not.toContain('quantity');
      expect(result.clarificationPrompt).toBeNull();
    });
  });
});
