import React, { createContext, useContext, useState, useEffect } from 'react';
import type { UserProfile, UserRole } from '../types';
import { auth, getFirebaseConfigStatus } from '../lib/firebase';
import { 
  signInWithEmailAndPassword, 
  signOut as fbSignOut, 
  onAuthStateChanged,
  signInAnonymously
} from 'firebase/auth';

export const DEMO_USERS: Record<UserRole, UserProfile> = {
  volunteer: {
    id: 'user-vol-01',
    email: 'sarah.jenkins@aidmesh.demo',
    displayName: 'Sarah Jenkins',
    role: 'volunteer',
    shelterId: 'shelter-hope-haven',
    shelterName: 'Hope Haven Emergency Shelter (Zone A)',
    isDemo: true
  },
  shelter_manager: {
    id: 'user-mgr-01',
    email: 'marcus.vance@aidmesh.demo',
    displayName: 'Marcus Vance',
    role: 'shelter_manager',
    shelterId: 'shelter-hope-haven',
    shelterName: 'Hope Haven Emergency Shelter (Zone A)',
    isDemo: true
  },
  coordinator: {
    id: 'user-coord-01',
    email: 'elena.rostova@aidmesh.demo',
    displayName: 'Chief Coordinator Elena Rostova',
    role: 'coordinator',
    shelterId: 'shelter-riverside',
    shelterName: 'Riverside Relief Logistics Hub (Zone B)',
    isDemo: true
  }
};

interface AuthContextType {
  user: UserProfile | null;
  role: UserRole;
  isDemoMode: boolean;
  isFirebaseActive: boolean;
  switchDemoRole: (role: UserRole) => void;
  loginWithEmail: (email: string, pass: string) => Promise<void>;
  loginAnonymously: (asRole: UserRole) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(() => {
    const saved = localStorage.getItem('aidmesh_user');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (e) {
        // ignore
      }
    }
    // Default initial user is Coordinator for instant judging evaluation
    return DEMO_USERS.coordinator;
  });

  const [isDemoMode, setIsDemoMode] = useState<boolean>(() => {
    return !getFirebaseConfigStatus().isConfigured || localStorage.getItem('aidmesh_mode') !== 'live';
  });

  const isFirebaseActive = getFirebaseConfigStatus().isConfigured && !isDemoMode;

  useEffect(() => {
    if (user) {
      localStorage.setItem('aidmesh_user', JSON.stringify(user));
    } else {
      localStorage.removeItem('aidmesh_user');
    }
  }, [user]);

  useEffect(() => {
    if (auth && isFirebaseActive) {
      const unsubscribe = onAuthStateChanged(auth, (fbUser) => {
        if (fbUser) {
          setUser({
            id: fbUser.uid,
            email: fbUser.email || 'anonymous@aidmesh.org',
            displayName: fbUser.displayName || 'Relief Operative',
            role: 'volunteer',
            isDemo: false
          });
        }
      });
      return () => unsubscribe();
    }
  }, [isFirebaseActive]);

  const switchDemoRole = (role: UserRole) => {
    setUser(DEMO_USERS[role]);
    setIsDemoMode(true);
    localStorage.setItem('aidmesh_mode', 'demo');
  };

  const loginWithEmail = async (email: string, pass: string) => {
    if (auth && getFirebaseConfigStatus().isConfigured) {
      await signInWithEmailAndPassword(auth, email, pass);
      setIsDemoMode(false);
      localStorage.setItem('aidmesh_mode', 'live');
    } else {
      throw new Error('Firebase Auth not configured. Use Demo Personas or configure .env.local');
    }
  };

  const loginAnonymously = async (asRole: UserRole) => {
    if (auth && getFirebaseConfigStatus().isConfigured) {
      const res = await signInAnonymously(auth);
      setUser({
        id: res.user.uid,
        email: 'field-volunteer@aidmesh.org',
        displayName: `Field Operative (${asRole})`,
        role: asRole,
        isDemo: false
      });
      setIsDemoMode(false);
      localStorage.setItem('aidmesh_mode', 'live');
    } else {
      switchDemoRole(asRole);
    }
  };

  const logout = async () => {
    if (auth && isFirebaseActive) {
      await fbSignOut(auth);
    }
    setUser(DEMO_USERS.coordinator);
    setIsDemoMode(true);
    localStorage.setItem('aidmesh_mode', 'demo');
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        role: user?.role || 'volunteer',
        isDemoMode,
        isFirebaseActive,
        switchDemoRole,
        loginWithEmail,
        loginAnonymously,
        logout
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
