import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import { initializeFirestore, getFirestore, type Firestore } from 'firebase/firestore';
import { 
  getAI, 
  GoogleAIBackend, 
  getGenerativeModel, 
  InferenceMode, 
  InferenceSource,
  Schema,
  type GenerativeModel,
  type AI
} from 'firebase/ai';

export interface FirebaseConfigStatus {
  isConfigured: boolean;
  projectId?: string;
  authDomain?: string;
  missingKeys: string[];
}

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || '',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || '',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || ''
};

export function getFirebaseConfigStatus(): FirebaseConfigStatus {
  const missingKeys: string[] = [];
  if (!firebaseConfig.apiKey) missingKeys.push('VITE_FIREBASE_API_KEY');
  if (!firebaseConfig.projectId) missingKeys.push('VITE_FIREBASE_PROJECT_ID');
  if (!firebaseConfig.appId) missingKeys.push('VITE_FIREBASE_APP_ID');

  const isConfigured = missingKeys.length === 0 && 
    !firebaseConfig.apiKey.includes('YOUR_') &&
    !firebaseConfig.projectId.includes('demo-placeholder');

  return {
    isConfigured,
    projectId: firebaseConfig.projectId || undefined,
    authDomain: firebaseConfig.authDomain || undefined,
    missingKeys
  };
}

let firebaseApp: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let firestoreInstance: Firestore | null = null;
let aiInstance: AI | null = null;

export function initializeFirebaseServices() {
  const status = getFirebaseConfigStatus();
  
  if (status.isConfigured) {
    try {
      firebaseApp = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
      authInstance = getAuth(firebaseApp);
      try {
        firestoreInstance = initializeFirestore(firebaseApp, {
          ignoreUndefinedProperties: true
        });
      } catch {
        firestoreInstance = getFirestore(firebaseApp);
      }
      
      // Initialize Firebase AI Logic with GoogleAIBackend (Gemini Developer API)
      aiInstance = getAI(firebaseApp, {
        backend: new GoogleAIBackend()
      });
      
      console.info('[AidMesh] Firebase and Firebase AI Logic initialized successfully with live project:', status.projectId);
    } catch (err) {
      console.warn('[AidMesh] Firebase live initialization error:', err);
    }
  } else {
    console.info('[AidMesh] Running in Demo & Offline-First Mode (Firebase configuration pending or demo placeholders active).');
  }

  return {
    app: firebaseApp,
    auth: authInstance,
    firestore: firestoreInstance,
    ai: aiInstance,
    status
  };
}

export async function initializeDeviceModel(
  model: GenerativeModel,
  onDownloadProgress?: (progressValue: number) => void
): Promise<void> {
  if (model && typeof model.initializeDeviceModel === 'function') {
    return await model.initializeDeviceModel(onDownloadProgress);
  }
  throw new Error('GenerativeModel instance does not implement initializeDeviceModel.');
}

export {
  firebaseApp,
  authInstance as auth,
  firestoreInstance as firestore,
  aiInstance as ai,
  InferenceMode,
  InferenceSource,
  GoogleAIBackend,
  getGenerativeModel,
  Schema
};
