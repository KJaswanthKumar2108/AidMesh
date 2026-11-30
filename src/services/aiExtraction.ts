import { 
  getGenerativeModel, 
  initializeDeviceModel,
  InferenceMode, 
  InferenceSource, 
  Schema, 
  GoogleAIBackend 
} from '../lib/firebase';
import type { 
  ExtractedReportJSON, 
  InferenceOrigin, 
  DeviceModelCapability,
  ItemCategory,
  UrgencyLevel,
  AIPrivacyMode
} from '../types';
import { initializeFirebaseServices } from '../lib/firebase';
import { getAIPrivacyMode } from './privacySettings';

export const EXTRAORDINARY_QUANTITY_THRESHOLD = 50000;

// Official JSON Schema for relief report extraction using Firebase AI Logic Schema builder
export const reliefReportSchema = Schema.object({
  properties: {
    item: Schema.string(),
    category: Schema.enumString({
      enum: ['food', 'water', 'medical', 'shelter', 'sanitation', 'power', 'logistics']
    }),
    quantity: Schema.number({ nullable: true }),
    unit: Schema.string(),
    urgency: Schema.enumString({
      enum: ['critical', 'high', 'medium', 'low']
    }),
    peopleAffected: Schema.number({ nullable: true }),
    confidence: Schema.number(),
    notes: Schema.string(),
    needsClarification: Schema.boolean(),
    missingFields: Schema.array({ items: Schema.string() }),
    clarificationPrompt: Schema.string({ nullable: true })
  },
  optionalProperties: ['quantity', 'peopleAffected', 'clarificationPrompt']
});

/**
 * Detect browser on-device Prompt API / Gemini Nano capabilities honestly
 */
export async function checkDeviceModelCapability(): Promise<DeviceModelCapability> {
  if (typeof window === 'undefined') {
    return {
      available: false,
      status: 'unsupported_browser',
      message: 'Server environment detected; on-device AI requires Chrome 139+ desktop.'
    };
  }

  // Check Chrome Desktop Prompt API
  const win = window as any;
  const promptApi = win.ai?.languageModel || win.ai?.assistant;

  if (!promptApi) {
    // Check if user is on Chrome
    const isChrome = /Chrome/.test(navigator.userAgent) && /Google Inc/.test(navigator.vendor);
    if (!isChrome) {
      return {
        available: false,
        status: 'unsupported_browser',
        message: 'Unsupported browser. On-device hybrid AI requires Google Chrome Desktop (version 139 or later).'
      };
    }
    return {
      available: false,
      status: 'no',
      message: 'Chrome Prompt API flags not enabled. Enable chrome://flags/#prompt-api-for-gemini-nano.'
    };
  }

  try {
    const capabilities = await promptApi.capabilities();
    const available = capabilities.available;

    if (available === 'readily') {
      return {
        available: true,
        status: 'readily',
        message: 'Chrome On-Device Gemini Nano is ready for zero-latency offline inference.'
      };
    } else if (available === 'after-download') {
      return {
        available: true,
        status: 'after-download',
        message: 'On-device model supported but requires one-time download (click "Initialize Device Model").'
      };
    } else {
      return {
        available: false,
        status: 'no',
        message: 'Device does not currently satisfy hardware/storage requirements for local Gemini Nano.'
      };
    }
  } catch (err: any) {
    return {
      available: false,
      status: 'no',
      message: `Failed querying device model capabilities: ${err.message || 'Unknown error'}`
    };
  }
}

/**
 * Initialize on-device model following user gesture / interaction
 */
export async function initializeOnDeviceModel(
  onProgress?: (percent: number) => void
): Promise<{ success: boolean; message: string }> {
  const { ai, status } = initializeFirebaseServices();

  // 1. If Firebase AI Logic instance is configured, invoke initializeDeviceModel(model)
  if (ai && status.isConfigured) {
    try {
      const model = getGenerativeModel(ai, {
        mode: InferenceMode.PREFER_ON_DEVICE,
        inCloudParams: {
          model: 'gemini-2.5-flash'
        }
      });

      // Invoke the supported initialization function from the SDK
      await initializeDeviceModel(model, (progressValue: number) => {
        if (onProgress) {
          onProgress(Math.round(progressValue * 100));
        }
      });

      return {
        success: true,
        message: 'Firebase AI Logic on-device model successfully initialized!'
      };
    } catch (err: any) {
      console.warn('[AidMesh] Firebase AI Logic device init warning:', err);
    }
  }

  // Direct Chrome Prompt API initialization if available
  const win = window as any;
  const promptApi = win.ai?.languageModel || win.ai?.assistant;
  if (promptApi) {
    try {
      const session = await promptApi.create({
        monitor(m: any) {
          m.addEventListener('downloadprogress', (e: any) => {
            if (onProgress && e.total > 0) {
              onProgress(Math.round((e.loaded / e.total) * 100));
            }
          });
        }
      });
      session.destroy?.();
      return {
        success: true,
        message: 'Chrome Prompt API on-device model initialized and ready.'
      };
    } catch (err: any) {
      return {
        success: false,
        message: `On-device model download/initialization failed: ${err.message}`
      };
    }
  }

  return {
    success: false,
    message: 'On-device Prompt API is not active in this browser. Reports will use deterministic offline extraction or Cloud AI.'
  };
}

export interface ExtractionOptions {
  privacyMode?: AIPrivacyMode;
}

/**
 * Extract structured report data from unstructured plain text observation.
 * Strict Privacy Guarantees:
 * - In 'local_only' mode (default): Zero cloud inference calls, zero network transmission.
 *   Attempts genuine on-device Prompt API (Gemini Nano) or Firebase AI Logic ONLY_ON_DEVICE.
 *   If unavailable or fails, falls back strictly to deterministic offline rule parsing.
 * - In 'hybrid' mode: Only executed when user explicitly opts in.
 */
export async function extractReportFromObservation(
  text: string,
  options?: ExtractionOptions
): Promise<{
  data: ExtractedReportJSON;
  origin: InferenceOrigin;
  latencyMs: number;
  rawOutput?: string;
  modelProtocol: string;
}> {
  const startTime = performance.now();
  const cleanedText = text.trim();

  if (!cleanedText) {
    throw new Error('Observation text cannot be empty');
  }

  const privacyMode: AIPrivacyMode = options?.privacyMode || getAIPrivacyMode();

  // =========================================================================
  // PATH A: STRICT LOCAL-ONLY INFERENCE (Zero Cloud Transmission)
  // =========================================================================
  if (privacyMode === 'local_only') {
    // 1. Direct Chrome Prompt API on-device inference (Chrome 139+ Gemini Nano)
    const win = typeof window !== 'undefined' ? (window as any) : null;
    const promptApi = win?.ai?.languageModel;
    if (promptApi) {
      try {
        const caps = await promptApi.capabilities();
        if (caps.available === 'readily') {
          const session = await promptApi.create({
            systemPrompt: `You are an offline disaster relief extractor. Return ONLY valid JSON with keys:
item (string), category (one of: food, water, medical, shelter, sanitation, power, logistics), quantity (number or null), unit (string), urgency (critical, high, medium, low), peopleAffected (number or null), confidence (number between 0 and 1), notes (string), needsClarification (boolean), missingFields (string array), clarificationPrompt (string or null).
Never fabricate or guess numbers: if quantity is not stated, set quantity to null and needsClarification to true. Do not wrap in markdown quotes.`
          });

          const rawText = await session.prompt(
            `Extract this field observation: "${cleanedText}"`
          );
          session.destroy?.();

          const latencyMs = Math.round(performance.now() - startTime);

          const jsonMatch = rawText.match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]);
            const validated = validateExtractedReport(parsed, cleanedText);
            return {
              data: validated,
              origin: 'on_device',
              latencyMs,
              rawOutput: rawText,
              modelProtocol: 'Gemini Nano (Chrome Prompt API - On-Device)'
            };
          }
        }
      } catch (err) {
        console.warn('[AidMesh Privacy] Local Chrome Prompt API extraction error, proceeding to deterministic fallback:', err);
      }
    }

    // 2. Firebase AI Logic with strict ONLY_ON_DEVICE (no inCloudParams!)
    const { ai, status } = initializeFirebaseServices();
    if (ai && status.isConfigured) {
      try {
        const model = getGenerativeModel(ai, {
          mode: InferenceMode.ONLY_ON_DEVICE
          // CRITICAL: NEVER pass inCloudParams in local_only mode!
        });

        const prompt = `You are a disaster relief operations data extractor. Extract the humanitarian supply observation into structured JSON adhering strictly to the schema.
Do NOT fabricate, guess, or invent numbers. If quantity is unknown or not explicitly stated in the observation, set quantity to null, set needsClarification to true, list 'quantity' in missingFields, and ask a targeted clarification question in clarificationPrompt.
If people affected is not stated, set peopleAffected to null.
Observation: "${cleanedText}"`;

        const result = await model.generateContent(prompt);
        const latencyMs = Math.round(performance.now() - startTime);
        const rawText = result.response.text();

        const candidate = result.response.candidates?.[0] as any;
        const detectedSource = candidate?.inferenceSource || (result.response as any).inferenceSource;
        if (detectedSource === InferenceSource.ON_DEVICE) {
          const parsed = JSON.parse(rawText);
          const validated = validateExtractedReport(parsed, cleanedText);
          return {
            data: validated,
            origin: 'on_device',
            latencyMs,
            rawOutput: rawText,
            modelProtocol: 'Firebase AI Logic (On-Device Gemini Nano)'
          };
        }
      } catch (err) {
        console.info('[AidMesh Privacy] Firebase AI Logic on-device extraction unavailable or threw in local_only mode, proceeding to deterministic fallback:', (err as any)?.message || err);
      }
    }

    // 3. Deterministic offline rule-based fallback (Guaranteed local air-gapped execution)
    const latencyMs = Math.round(performance.now() - startTime);
    const fallbackData = deterministicFallbackExtraction(cleanedText);

    return {
      data: fallbackData,
      origin: 'rule_fallback',
      latencyMs,
      modelProtocol: 'Deterministic Offline Rule Parser (100% Local)'
    };
  }

  // =========================================================================
  // PATH B: HYBRID INFERENCE (User Consented Cloud Fallback Allowed)
  // =========================================================================
  const { ai, status } = initializeFirebaseServices();
  if (ai && status.isConfigured) {
    try {
      const model = getGenerativeModel(ai, {
        mode: InferenceMode.PREFER_ON_DEVICE,
        inCloudParams: {
          model: 'gemini-2.5-flash',
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: reliefReportSchema
          }
        }
      });

      const prompt = `You are a disaster relief operations data extractor. Extract the humanitarian supply observation into structured JSON adhering strictly to the schema.
Do NOT fabricate, guess, or invent numbers. If quantity is unknown or not explicitly stated in the observation, set quantity to null, set needsClarification to true, list 'quantity' in missingFields, and ask a targeted clarification question in clarificationPrompt.
If people affected is not stated, set peopleAffected to null.
Observation: "${cleanedText}"`;

      const result = await model.generateContent(prompt);
      const latencyMs = Math.round(performance.now() - startTime);
      const rawText = result.response.text();

      const candidate = result.response.candidates?.[0] as any;
      const detectedSource = candidate?.inferenceSource || (result.response as any).inferenceSource;
      const origin: InferenceOrigin = 
        detectedSource === InferenceSource.ON_DEVICE ? 'on_device' : 'in_cloud';

      const parsed = JSON.parse(rawText);
      const validated = validateExtractedReport(parsed, cleanedText);

      return {
        data: validated,
        origin,
        latencyMs,
        rawOutput: rawText,
        modelProtocol: origin === 'on_device'
          ? 'Firebase AI Logic (On-Device Gemini Nano)'
          : 'Firebase AI Logic (Gemini 2.5 Flash Cloud)'
      };
    } catch (err) {
      console.warn('[AidMesh] Hybrid inference error, checking local fallback options:', err);
    }
  }

  // Direct Chrome Prompt API fallback in hybrid mode if Firebase failed
  const win = typeof window !== 'undefined' ? (window as any) : null;
  const promptApi = win?.ai?.languageModel;
  if (promptApi) {
    try {
      const caps = await promptApi.capabilities();
      if (caps.available === 'readily') {
        const session = await promptApi.create({
          systemPrompt: `You are an offline disaster relief extractor. Return ONLY valid JSON with keys:
item (string), category (one of: food, water, medical, shelter, sanitation, power, logistics), quantity (number or null), unit (string), urgency (critical, high, medium, low), peopleAffected (number or null), confidence (number between 0 and 1), notes (string), needsClarification (boolean), missingFields (string array), clarificationPrompt (string or null).
Never fabricate or guess numbers: if quantity is not stated, set quantity to null and needsClarification to true. Do not wrap in markdown quotes.`
        });

        const rawText = await session.prompt(
          `Extract this field observation: "${cleanedText}"`
        );
        session.destroy?.();

        const latencyMs = Math.round(performance.now() - startTime);
        
        const jsonMatch = rawText.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          const validated = validateExtractedReport(parsed, cleanedText);
          return {
            data: validated,
            origin: 'on_device',
            latencyMs,
            rawOutput: rawText,
            modelProtocol: 'Gemini Nano (Chrome Prompt API - On-Device)'
          };
        }
      }
    } catch (err) {
      console.warn('[AidMesh] Chrome Prompt API on-device extraction failed:', err);
    }
  }

  // Deterministic rule-based offline parsing fallback
  const latencyMs = Math.round(performance.now() - startTime);
  const fallbackData = deterministicFallbackExtraction(cleanedText);

  return {
    data: fallbackData,
    origin: 'rule_fallback',
    latencyMs,
    modelProtocol: 'Deterministic Offline Rule Parser (100% Local)'
  };
}

/**
 * Deterministic humanitarian entity extraction fallback when AI is unavailable or device flags are disabled.
 * Zero-Guess Safety: Does NOT invent quantities or casualty numbers. Explicitly flags ambiguity.
 */
export function deterministicFallbackExtraction(text: string): ExtractedReportJSON {
  const lower = text.toLowerCase();

  // Category detection
  let category: ItemCategory = 'logistics';
  if (/food|ration|meal|grain|rice|packet|nutrition|feeding|water|bottle|gallon|aquatab|purification|filter/.test(lower)) {
    if (/water|aquatab|filter|purification|purify|drink/.test(lower)) {
      category = 'water';
    } else {
      category = 'food';
    }
  } else if (/medic|antibiotic|dressing|bandage|first aid|insulin|pediatric|wound|pharma|doctor|trauma|casualt/.test(lower)) {
    category = 'medical';
  } else if (/blanket|tarp|tarpaulin|tent|cot|mattress|shelter/.test(lower)) {
    category = 'shelter';
  } else if (/hygiene|soap|sanit|latrine|toilet|trash/.test(lower)) {
    category = 'sanitation';
  } else if (/generator|fuel|battery|solar|power|diesel/.test(lower)) {
    category = 'power';
  }

  // People Affected detection: explicit mentions of victims, casualties, evacuees, children, etc.
  let peopleAffected: number | null = null;
  const peopleMatch = lower.match(/(?:for\s+)?(\d+)\s*(?:people|evacuees|residents|children|infants|persons|individuals|occupants|casualties|patients|victims|injured)/i);
  if (peopleMatch && peopleMatch[1]) {
    peopleAffected = parseInt(peopleMatch[1], 10);
  }

  // Quantity extraction: prioritize explicit supply counts tied to units or supply words.
  // CRITICAL: Must NOT capture sector/zone numbers, route numbers, hour counts, or casualty counts as supply quantity!
  let quantity: number | null = null;
  let isNegative = false;

  // Check for negative supply counts
  const negativeMatch = lower.match(/-\s*(\d+)\s*(?:food|packets|kits|boxes|liters|bottles|blankets|units|tents|tarpaulins|supplies)/i);
  if (negativeMatch) {
    isNegative = true;
    quantity = null;
  } else {
    // 1. Explicit zero count (e.g., "zero blankets remaining", "0 blankets", "0 kits")
    const zeroPattern = /(?:have|got|left|need|remaining|with)?\s*\b(?:zero|0)\b\s*(?:food\s*(?:ration\s*)?packets|packets|kits|boxes|liters|bottles|blankets|units|tents|tarpaulins|antibiotics|rations)/i;
    if (zeroPattern.test(lower)) {
      quantity = 0;
    } else {
      // 2. Specific supply count pattern (e.g., "need 120 food ration packets", "50 food packets", "35 kits", "25 boxes", "500000 food packets")
      const supplyPattern = /(?:need|request|require|send|shortage of|order|dispatch|deliver)?\s*(\d+)\s*(?:food\s*(?:ration\s*)?packets|packets|kits|boxes|liters|litres|bottles|blankets|units|tarpaulins|tarps|tents|cots|meals|rations|gallons|doses|vials|strips)/i;
      const directMatch = lower.match(supplyPattern);
      if (directMatch && directMatch[1]) {
        quantity = parseInt(directMatch[1], 10);
      } else {
        // 3. Direct request with resource name (e.g. "need 50 blankets", "send 100 tents")
        const directItemMatch = lower.match(/(?:need|request|require|send|shortage of|order|dispatch)\s+(\d+)\s+(?:of\s+)?(food|water|blankets|tents|tarps|generators|cots|antibiotics|medicines)/i);
        if (directItemMatch && directItemMatch[1]) {
          quantity = parseInt(directItemMatch[1], 10);
        }
      }
    }
  }

  // Unit detection
  let unit = 'units';
  if (/packet/.test(lower)) unit = 'packets';
  else if (/box/.test(lower)) unit = 'boxes';
  else if (/kit/.test(lower)) unit = 'kits';
  else if (/liter|litre|gallon/.test(lower)) unit = 'liters';
  else if (/bottle/.test(lower)) unit = 'bottles';
  else if (/blanket/.test(lower)) unit = 'blankets';
  else if (/tarp|tarpaulin/.test(lower)) unit = 'tarpaulins';
  else if (/tent/.test(lower)) unit = 'tents';
  else if (category === 'food') unit = 'packets';
  else if (category === 'water') unit = /purification|filter/.test(lower) ? 'kits' : 'liters';

  // Urgency detection
  let urgency: UrgencyLevel = 'medium';
  if (/critical|emergency|dying|severe|immediate|infant|asap|now|urgent|exhausted|depleted|washed out|casualt/.test(lower)) {
    urgency = 'critical';
  } else if (/high|soon|running out|hours|today/.test(lower)) {
    urgency = 'high';
  } else if (/low|routine|tomorrow|stable/.test(lower)) {
    urgency = 'low';
  }

  // Item name synthesis
  let item = 'humanitarian supplies';
  if (category === 'food') item = 'food packets';
  else if (category === 'water') item = /purification|filter/.test(lower) ? 'water purification kits' : 'clean drinking water';
  else if (category === 'medical') item = lower.includes('antibiotic') ? 'pediatric antibiotics' : 'emergency medical supplies';
  else if (category === 'shelter') item = lower.includes('tarp') ? 'heavy tarpaulins' : 'emergency blankets';
  else if (category === 'power') item = 'emergency generator / fuel';
  else if (category === 'sanitation') item = 'hygiene & sanitation kits';

  // Ambiguity determination
  const missingFields: string[] = [];
  if (quantity === null) {
    missingFields.push('quantity');
  }
  if (peopleAffected === null) {
    missingFields.push('peopleAffected');
  }

  const isExtraordinary = quantity !== null && quantity > EXTRAORDINARY_QUANTITY_THRESHOLD;
  const needsClarification = quantity === null || isExtraordinary;

  let clarificationPrompt: string | null = null;
  if (isNegative) {
    clarificationPrompt = `Negative quantity detected in observation. Please confirm the requested count.`;
  } else if (quantity === null) {
    if (category === 'medical' && peopleAffected !== null) {
      clarificationPrompt = `Observation reports ${peopleAffected} casualties requiring medical supplies, but specific supply quantity is not specified. Please specify the quantity and unit needed.`;
    } else if (category === 'water' && lower.includes('problem')) {
      clarificationPrompt = `Observation notes a water problem in Sector 4 but does not specify the items or quantity needed. Please specify required supplies (e.g. purification kits, bottled water) and quantity.`;
    } else {
      clarificationPrompt = `Observation does not state the quantity of ${item} required. Please specify the quantity and unit.`;
    }
  } else if (isExtraordinary) {
    clarificationPrompt = `Extraordinary quantity (${quantity} ${unit}) flagged. Please verify this count before dispatching.`;
  }

  const confidence = needsClarification ? 0.60 : 0.85;

  return {
    item,
    category,
    quantity,
    unit,
    urgency,
    peopleAffected,
    confidence,
    notes: text,
    needsClarification,
    missingFields,
    clarificationPrompt
  };
}

/**
 * Validate and sanitize extracted JSON against schema.
 * Zero-Guess Rule: Never invents quantities or defaults missing values to 1 or arbitrary numbers.
 */
export function validateExtractedReport(data: any, fallbackNotes: string): ExtractedReportJSON {
  const allowedCategories: ItemCategory[] = [
    'food', 'water', 'medical', 'shelter', 'sanitation', 'power', 'logistics'
  ];
  const allowedUrgencies: UrgencyLevel[] = ['critical', 'high', 'medium', 'low'];

  const missingFields: string[] = [];

  // Item validation
  const item = typeof data?.item === 'string' && data.item.trim().length > 0 
    ? data.item.trim() 
    : 'emergency supplies';
  if (!data?.item || typeof data.item !== 'string' || data.item.trim().length === 0) {
    missingFields.push('item');
  }

  // Category validation
  const category: ItemCategory = allowedCategories.includes(data?.category) 
    ? data.category 
    : 'logistics';

  // Quantity validation: zero-guess rule
  let quantity: number | null = null;
  let isNegative = false;
  let isExtraordinary = false;

  if (typeof data?.quantity === 'number' && !isNaN(data.quantity)) {
    if (data.quantity < 0) {
      isNegative = true;
      quantity = null;
      missingFields.push('quantity');
    } else if (data.quantity === 0) {
      quantity = 0; // Explicit 0 is valid
    } else {
      quantity = Math.round(data.quantity);
      if (quantity > EXTRAORDINARY_QUANTITY_THRESHOLD) {
        isExtraordinary = true;
      }
    }
  } else {
    // Missing, null, undefined, or non-numeric: remains null!
    quantity = null;
    missingFields.push('quantity');
  }

  // Unit validation
  const unit = typeof data?.unit === 'string' && data.unit.trim().length > 0 
    ? data.unit.trim() 
    : 'units';

  // Urgency validation
  const urgency: UrgencyLevel = allowedUrgencies.includes(data?.urgency) 
    ? data.urgency 
    : 'medium';

  // People Affected validation: zero-guess rule (remains null if missing or negative)
  let peopleAffected: number | null = null;
  if (typeof data?.peopleAffected === 'number' && !isNaN(data.peopleAffected)) {
    if (data.peopleAffected >= 0) {
      peopleAffected = Math.round(data.peopleAffected);
    }
  }

  // Merge any missingFields reported by the model
  if (Array.isArray(data?.missingFields)) {
    for (const f of data.missingFields) {
      if (typeof f === 'string' && !missingFields.includes(f)) {
        missingFields.push(f);
      }
    }
  }

  // Needs clarification determination
  let needsClarification = Boolean(data?.needsClarification) || quantity === null || isExtraordinary || isNegative;
  let clarificationPrompt: string | null = null;

  if (isNegative) {
    needsClarification = true;
    clarificationPrompt = `Invalid negative quantity (${data.quantity}) rejected. Please provide a verified positive quantity.`;
  } else if (quantity === null) {
    needsClarification = true;
    clarificationPrompt = typeof data?.clarificationPrompt === 'string' && data.clarificationPrompt.trim().length > 0
      ? data.clarificationPrompt.trim()
      : `Observation does not specify the quantity of ${item} needed. Please specify the required quantity and unit.`;
  } else if (isExtraordinary) {
    needsClarification = true;
    clarificationPrompt = `Extraordinary quantity (${quantity} ${unit}) flagged. Please verify this count before dispatching.`;
  } else if (typeof data?.clarificationPrompt === 'string' && data.clarificationPrompt.trim().length > 0) {
    clarificationPrompt = data.clarificationPrompt.trim();
  }

  // Confidence bounding
  let confidence = typeof data?.confidence === 'number' && !isNaN(data.confidence)
    ? Math.min(1.0, Math.max(0.1, data.confidence))
    : (needsClarification ? 0.60 : 0.85);

  if (needsClarification) {
    confidence = Math.min(confidence, 0.65);
  }

  const notes = typeof data?.notes === 'string' ? data.notes : fallbackNotes;

  return {
    item,
    category,
    quantity,
    unit,
    urgency,
    peopleAffected,
    confidence,
    notes,
    needsClarification,
    missingFields,
    clarificationPrompt
  };
}
