import { describe, it, beforeAll, afterAll, beforeEach, expect } from 'vitest';
import { 
  initializeTestEnvironment, 
  assertFails, 
  assertSucceeds, 
  type RulesTestEnvironment 
} from '@firebase/rules-unit-testing';
import * as fs from 'fs';
import * as path from 'path';
import * as net from 'net';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs } from 'firebase/firestore';
import { syncImmutableAuditEvent } from '../context/SyncContext';
import { db, enqueueSync } from '../db';
import type { AuditLogEvent } from '../types';

async function isPortReachable(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(800);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => {
      resolve(false);
    });
    socket.connect(port, host);
  });
}

describe('Firestore Security Rules', { timeout: 15000 }, () => {
  let testEnv: RulesTestEnvironment | null = null;
  let emulatorAvailable = false;
  const rules = fs.readFileSync(path.resolve(__dirname, '../../firestore.rules'), 'utf8');
  const projectId = 'aidmesh-security-audit';

  beforeAll(async () => {
    emulatorAvailable = await isPortReachable(8080);
    if (!emulatorAvailable) {
      console.info('[AidMesh Test] Firestore emulator not active on port 8080. Use `npm run test:rules` to execute live emulator rules tests.');
      return;
    }

    testEnv = await initializeTestEnvironment({
      projectId,
      firestore: {
        rules,
        host: '127.0.0.1',
        port: 8080
      }
    });
  });

  afterAll(async () => {
    if (testEnv) {
      await testEnv.cleanup();
    }
  });

  beforeEach(async (context) => {
    if (!testEnv) {
      context.skip();
      return;
    }
    await testEnv.clearFirestore();
  });

  // ==========================================
  // User Management & Role Escalation Tests
  // ==========================================
  describe('Users Collection & Role Escalation', () => {
    it('prevents a volunteer from assigning themselves the coordinator or shelter_manager role on signup', async () => {
      const volunteerContext = testEnv.authenticatedContext('user_vol_1');
      const userRef = doc(volunteerContext.firestore(), 'users', 'user_vol_1');

      // Attempting to become coordinator
      await assertFails(
        setDoc(userRef, {
          id: 'user_vol_1',
          email: 'vol@aidmesh.org',
          displayName: 'Rogue Volunteer',
          role: 'coordinator',
          createdAt: new Date().toISOString()
        })
      );

      // Attempting to become shelter manager
      await assertFails(
        setDoc(userRef, {
          id: 'user_vol_1',
          email: 'vol@aidmesh.org',
          displayName: 'Rogue Volunteer',
          role: 'shelter_manager',
          shelterId: 'shelter_hope_haven',
          createdAt: new Date().toISOString()
        })
      );

      // Successfully creating own account with role 'volunteer'
      await assertSucceeds(
        setDoc(userRef, {
          id: 'user_vol_1',
          email: 'vol@aidmesh.org',
          displayName: 'Honest Volunteer',
          role: 'volunteer',
          createdAt: new Date().toISOString()
        })
      );
    });

    it('prevents a volunteer from updating their own role or shelterId to escalate privileges', async () => {
      // Seed volunteer user doc using admin context
      await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'users', 'user_vol_1'), {
          id: 'user_vol_1',
          email: 'vol@aidmesh.org',
          displayName: 'Honest Volunteer',
          role: 'volunteer',
          createdAt: new Date().toISOString()
        });
      });

      const volunteerContext = testEnv.authenticatedContext('user_vol_1');
      const userRef = doc(volunteerContext.firestore(), 'users', 'user_vol_1');

      // Attempting to change role to coordinator
      await assertFails(
        updateDoc(userRef, {
          role: 'coordinator'
        })
      );

      // Attempting to assign themselves a shelterId
      await assertFails(
        updateDoc(userRef, {
          shelterId: 'shelter_hope_haven'
        })
      );

      // Permitted profile update (displayName) succeeds
      await assertSucceeds(
        updateDoc(userRef, {
          displayName: 'Volunteer Updated Name',
          updatedAt: new Date().toISOString()
        })
      );
    });

    it('prevents a volunteer from changing another user\'s role or profile', async () => {
      // Seed target user
      await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'users', 'user_target_2'), {
          id: 'user_target_2',
          email: 'target@aidmesh.org',
          displayName: 'Target User',
          role: 'volunteer',
          createdAt: new Date().toISOString()
        });
      });

      const volunteerContext = testEnv.authenticatedContext('user_vol_1');
      const targetUserRef = doc(volunteerContext.firestore(), 'users', 'user_target_2');

      // Attempting to modify someone else's document
      await assertFails(
        updateDoc(targetUserRef, {
          displayName: 'Tampered Name'
        })
      );
    });
  });

  // ==========================================
  // Inventory Management & Cross-Shelter Tests
  // ==========================================
  describe('Inventory Collection & Cross-Shelter Authorization', () => {
    beforeEach(async () => {
      // Seed user profiles and initial inventory
      await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'users', 'manager_hope'), {
          id: 'manager_hope',
          role: 'shelter_manager',
          shelterId: 'shelter_hope_haven'
        });
        await setDoc(doc(context.firestore(), 'users', 'manager_riverside'), {
          id: 'manager_riverside',
          role: 'shelter_manager',
          shelterId: 'shelter_riverside'
        });
        await setDoc(doc(context.firestore(), 'users', 'coordinator_1'), {
          id: 'coordinator_1',
          role: 'coordinator'
        });
        await setDoc(doc(context.firestore(), 'users', 'user_vol_1'), {
          id: 'user_vol_1',
          role: 'volunteer'
        });

        // Riverside inventory
        await setDoc(doc(context.firestore(), 'inventory', 'inv_riverside_food'), {
          id: 'inv_riverside_food',
          shelterId: 'shelter_riverside',
          item: 'food packets',
          totalQuantity: 200,
          availableQuantity: 50,
          allocatedQuantity: 0,
          reservedQuantity: 150
        });
      });
    });

    it('prevents a shelter manager from modifying another shelter\'s inventory', async () => {
      const hopeManagerContext = testEnv.authenticatedContext('manager_hope');
      const riversideInvRef = doc(hopeManagerContext.firestore(), 'inventory', 'inv_riverside_food');

      // Hope Haven manager trying to tamper with Riverside Hub inventory
      await assertFails(
        updateDoc(riversideInvRef, {
          availableQuantity: 10
        })
      );
    });

    it('allows a shelter manager to update their own shelter\'s inventory with valid quantities', async () => {
      const riversideManagerContext = testEnv.authenticatedContext('manager_riverside');
      const riversideInvRef = doc(riversideManagerContext.firestore(), 'inventory', 'inv_riverside_food');

      await assertSucceeds(
        updateDoc(riversideInvRef, {
          availableQuantity: 40,
          allocatedQuantity: 10,
          lastUpdated: new Date().toISOString()
        })
      );
    });

    it('allows a shelter manager to create inventory at their assigned shelter with valid finite quantities', async () => {
      const hopeManagerContext = testEnv.authenticatedContext('manager_hope');
      const invRef = doc(hopeManagerContext.firestore(), 'inventory', 'inv_hope_food');

      await assertSucceeds(
        setDoc(invRef, {
          id: 'inv_hope_food',
          shelterId: 'shelter_hope_haven',
          item: 'canned beans',
          totalQuantity: 100,
          availableQuantity: 50,
          allocatedQuantity: 0,
          reservedQuantity: 50,
          unit: 'cans',
          lastUpdated: new Date().toISOString()
        })
      );
    });

    it('allows creation of inventory with zero quantity (valid exhausted inventory)', async () => {
      const hopeManagerContext = testEnv.authenticatedContext('manager_hope');
      const invRef = doc(hopeManagerContext.firestore(), 'inventory', 'inv_hope_zero');

      await assertSucceeds(
        setDoc(invRef, {
          id: 'inv_hope_zero',
          shelterId: 'shelter_hope_haven',
          item: 'water purification tabs',
          totalQuantity: 0,
          availableQuantity: 0,
          unit: 'tabs',
          lastUpdated: new Date().toISOString()
        })
      );
    });

    it('allows inventory creation without optional allocatedQuantity or reservedQuantity', async () => {
      const hopeManagerContext = testEnv.authenticatedContext('manager_hope');
      const invRef = doc(hopeManagerContext.firestore(), 'inventory', 'inv_hope_opt');

      await assertSucceeds(
        setDoc(invRef, {
          id: 'inv_hope_opt',
          shelterId: 'shelter_hope_haven',
          item: 'blankets',
          totalQuantity: 50,
          availableQuantity: 50,
          unit: 'pieces',
          lastUpdated: new Date().toISOString()
        })
      );
    });

    it('allows a coordinator to create and update inventory with valid finite quantities', async () => {
      const coordContext = testEnv.authenticatedContext('coordinator_1');
      const invRef = doc(coordContext.firestore(), 'inventory', 'inv_coord_created');

      await assertSucceeds(
        setDoc(invRef, {
          id: 'inv_coord_created',
          shelterId: 'shelter_riverside',
          item: 'generator fuel',
          totalQuantity: 500,
          availableQuantity: 500,
          unit: 'liters',
          lastUpdated: new Date().toISOString()
        })
      );

      await assertSucceeds(
        updateDoc(invRef, {
          availableQuantity: 400,
          allocatedQuantity: 100,
          lastUpdated: new Date().toISOString()
        })
      );
    });

    it('rejects inventory creation with Infinity for each applicable numeric field', async () => {
      const hopeManagerContext = testEnv.authenticatedContext('manager_hope');

      // availableQuantity Infinity
      await assertFails(
        setDoc(doc(hopeManagerContext.firestore(), 'inventory', 'inv_inf_avail'), {
          id: 'inv_inf_avail',
          shelterId: 'shelter_hope_haven',
          item: 'food',
          totalQuantity: 100,
          availableQuantity: Infinity
        })
      );

      // totalQuantity Infinity
      await assertFails(
        setDoc(doc(hopeManagerContext.firestore(), 'inventory', 'inv_inf_total'), {
          id: 'inv_inf_total',
          shelterId: 'shelter_hope_haven',
          item: 'food',
          totalQuantity: Infinity,
          availableQuantity: 100
        })
      );

      // allocatedQuantity Infinity
      await assertFails(
        setDoc(doc(hopeManagerContext.firestore(), 'inventory', 'inv_inf_alloc'), {
          id: 'inv_inf_alloc',
          shelterId: 'shelter_hope_haven',
          item: 'food',
          totalQuantity: 100,
          availableQuantity: 100,
          allocatedQuantity: Infinity
        })
      );

      // reservedQuantity Infinity
      await assertFails(
        setDoc(doc(hopeManagerContext.firestore(), 'inventory', 'inv_inf_res'), {
          id: 'inv_inf_res',
          shelterId: 'shelter_hope_haven',
          item: 'food',
          totalQuantity: 100,
          availableQuantity: 100,
          reservedQuantity: Infinity
        })
      );
    });

    it('rejects inventory creation with negative or non-numeric values', async () => {
      const hopeManagerContext = testEnv.authenticatedContext('manager_hope');

      // Negative quantity
      await assertFails(
        setDoc(doc(hopeManagerContext.firestore(), 'inventory', 'inv_neg_qty'), {
          id: 'inv_neg_qty',
          shelterId: 'shelter_hope_haven',
          item: 'food',
          totalQuantity: 100,
          availableQuantity: -10
        })
      );

      // Non-numeric string
      await assertFails(
        setDoc(doc(hopeManagerContext.firestore(), 'inventory', 'inv_str_qty'), {
          id: 'inv_str_qty',
          shelterId: 'shelter_hope_haven',
          item: 'food',
          totalQuantity: 100,
          availableQuantity: '50'
        })
      );
    });

    it('rejects inventory update with Infinity for shelter managers and coordinators', async () => {
      const riversideManagerContext = testEnv.authenticatedContext('manager_riverside');
      const coordContext = testEnv.authenticatedContext('coordinator_1');
      const riversideInvRef = doc(riversideManagerContext.firestore(), 'inventory', 'inv_riverside_food');
      const coordInvRef = doc(coordContext.firestore(), 'inventory', 'inv_riverside_food');

      // Shelter manager update with Infinity
      await assertFails(
        updateDoc(riversideInvRef, {
          availableQuantity: Infinity
        })
      );

      // Coordinator update with Infinity
      await assertFails(
        updateDoc(coordInvRef, {
          availableQuantity: Infinity
        })
      );

      // Coordinator update with reservedQuantity Infinity
      await assertFails(
        updateDoc(coordInvRef, {
          reservedQuantity: Infinity
        })
      );
    });

    it('rejects inventory update with negative or non-numeric values', async () => {
      const riversideManagerContext = testEnv.authenticatedContext('manager_riverside');
      const riversideInvRef = doc(riversideManagerContext.firestore(), 'inventory', 'inv_riverside_food');

      await assertFails(
        updateDoc(riversideInvRef, {
          availableQuantity: -20
        })
      );

      await assertFails(
        updateDoc(riversideInvRef, {
          availableQuantity: 'twenty'
        })
      );
    });

    it('prevents a volunteer from creating or updating inventory', async () => {
      const volContext = testEnv.authenticatedContext('user_vol_1');
      const invRef = doc(volContext.firestore(), 'inventory', 'inv_vol_tamper');

      // Volunteer creating inventory
      await assertFails(
        setDoc(invRef, {
          id: 'inv_vol_tamper',
          shelterId: 'shelter_hope_haven',
          item: 'food',
          totalQuantity: 100,
          availableQuantity: 100
        })
      );

      // Volunteer updating existing inventory
      const existingRef = doc(volContext.firestore(), 'inventory', 'inv_riverside_food');
      await assertFails(
        updateDoc(existingRef, {
          availableQuantity: 100
        })
      );
    });
  });

  // ==========================================
  // Allocation Approval & Workflow Tests
  // ==========================================
  describe('Allocations Collection & Workflow Approvals', () => {
    beforeEach(async () => {
      await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'users', 'manager_hope'), {
          id: 'manager_hope',
          role: 'shelter_manager',
          shelterId: 'shelter_hope_haven'
        });
        await setDoc(doc(context.firestore(), 'users', 'coordinator_1'), {
          id: 'coordinator_1',
          role: 'coordinator'
        });
        await setDoc(doc(context.firestore(), 'users', 'user_vol_1'), {
          id: 'user_vol_1',
          role: 'volunteer'
        });

        // Proposed allocation
        await setDoc(doc(context.firestore(), 'allocations', 'alloc_test_1'), {
          id: 'alloc_test_1',
          sourceShelterId: 'shelter_riverside',
          targetShelterId: 'shelter_hope_haven',
          item: 'food packets',
          quantity: 50,
          unit: 'packets',
          status: 'proposed'
        });
      });
    });

    it('allows an authenticated volunteer to propose an allocation with a valid finite quantity', async () => {
      const volContext = testEnv.authenticatedContext('user_vol_1');
      const allocRef = doc(volContext.firestore(), 'allocations', 'alloc_valid_prop');

      await assertSucceeds(
        setDoc(allocRef, {
          id: 'alloc_valid_prop',
          sourceShelterId: 'shelter_riverside',
          targetShelterId: 'shelter_hope_haven',
          item: 'food packets',
          quantity: 50,
          unit: 'packets',
          status: 'proposed'
        })
      );
    });

    it('rejects allocation creation with Infinity', async () => {
      const volContext = testEnv.authenticatedContext('user_vol_1');
      const allocRef = doc(volContext.firestore(), 'allocations', 'alloc_inf_prop');

      await assertFails(
        setDoc(allocRef, {
          id: 'alloc_inf_prop',
          sourceShelterId: 'shelter_riverside',
          targetShelterId: 'shelter_hope_haven',
          item: 'food packets',
          quantity: Infinity,
          unit: 'packets',
          status: 'proposed'
        })
      );
    });

    it('rejects allocation creation with zero, negative, null, and non-numeric quantity', async () => {
      const volContext = testEnv.authenticatedContext('user_vol_1');

      // Quantity = 0
      await assertFails(
        setDoc(doc(volContext.firestore(), 'allocations', 'alloc_zero_qty'), {
          id: 'alloc_zero_qty',
          sourceShelterId: 'shelter_riverside',
          targetShelterId: 'shelter_hope_haven',
          item: 'food packets',
          quantity: 0,
          unit: 'packets',
          status: 'proposed'
        })
      );

      // Quantity = -25
      await assertFails(
        setDoc(doc(volContext.firestore(), 'allocations', 'alloc_neg_qty'), {
          id: 'alloc_neg_qty',
          sourceShelterId: 'shelter_riverside',
          targetShelterId: 'shelter_hope_haven',
          item: 'food packets',
          quantity: -25,
          unit: 'packets',
          status: 'proposed'
        })
      );

      // Quantity = null
      await assertFails(
        setDoc(doc(volContext.firestore(), 'allocations', 'alloc_null_qty'), {
          id: 'alloc_null_qty',
          sourceShelterId: 'shelter_riverside',
          targetShelterId: 'shelter_hope_haven',
          item: 'food packets',
          quantity: null,
          unit: 'packets',
          status: 'proposed'
        })
      );

      // Quantity = '50'
      await assertFails(
        setDoc(doc(volContext.firestore(), 'allocations', 'alloc_str_qty'), {
          id: 'alloc_str_qty',
          sourceShelterId: 'shelter_riverside',
          targetShelterId: 'shelter_hope_haven',
          item: 'food packets',
          quantity: '50',
          unit: 'packets',
          status: 'proposed'
        })
      );
    });

    it('rejects allocation update attempting to change quantity to Infinity', async () => {
      const coordContext = testEnv.authenticatedContext('coordinator_1');
      const allocRef = doc(coordContext.firestore(), 'allocations', 'alloc_test_1');

      await assertFails(
        updateDoc(allocRef, {
          quantity: Infinity,
          status: 'approved'
        })
      );
    });

    it('rejects allocation update attempting to mutate quantity (quantity immutability)', async () => {
      const coordContext = testEnv.authenticatedContext('coordinator_1');
      const allocRef = doc(coordContext.firestore(), 'allocations', 'alloc_test_1');

      // alloc_test_1 was proposed with quantity: 50. Mutating to 60 must fail.
      await assertFails(
        updateDoc(allocRef, {
          quantity: 60,
          status: 'approved'
        })
      );
    });

    it('prevents a shelter manager from approving an allocation (Coordinator-Only Privilege)', async () => {
      const hopeManagerContext = testEnv.authenticatedContext('manager_hope');
      const allocRef = doc(hopeManagerContext.firestore(), 'allocations', 'alloc_test_1');

      await assertFails(
        updateDoc(allocRef, {
          status: 'approved'
        })
      );
    });

    it('allows a valid coordinator to approve a proposed allocation', async () => {
      const coordContext = testEnv.authenticatedContext('coordinator_1');
      const allocRef = doc(coordContext.firestore(), 'allocations', 'alloc_test_1');

      await assertSucceeds(
        updateDoc(allocRef, {
          status: 'approved'
        })
      );
    });
  });

  // ==========================================
  // Audit Trail Immutability & Hardened Read RBAC Tests
  // ==========================================
  describe('Audit Events Collection (Hardened RBAC & Immutable Ledger)', () => {
    beforeEach(async () => {
      await testEnv.withSecurityRulesDisabled(async (context) => {
        // Users
        await setDoc(doc(context.firestore(), 'users', 'coordinator_1'), {
          id: 'coordinator_1',
          role: 'coordinator'
        });
        await setDoc(doc(context.firestore(), 'users', 'shelter_mgr_1'), {
          id: 'shelter_mgr_1',
          role: 'shelter_manager',
          shelterId: 'shelter_hope_haven'
        });
        await setDoc(doc(context.firestore(), 'users', 'user_vol_1'), {
          id: 'user_vol_1',
          role: 'volunteer'
        });
        await setDoc(doc(context.firestore(), 'users', 'user_vol_2'), {
          id: 'user_vol_2',
          role: 'volunteer'
        });

        // Seeded audit events authored by different users
        await setDoc(doc(context.firestore(), 'audit_events', 'audit_coord_1'), {
          id: 'audit_coord_1',
          actorId: 'coordinator_1',
          action: 'allocation_approved',
          targetType: 'allocation',
          targetId: 'alloc_test_1',
          timestamp: new Date().toISOString()
        });
        await setDoc(doc(context.firestore(), 'audit_events', 'audit_vol_1'), {
          id: 'audit_vol_1',
          actorId: 'user_vol_1',
          action: 'report_created',
          targetType: 'report',
          targetId: 'rep_101',
          timestamp: new Date().toISOString()
        });
        await setDoc(doc(context.firestore(), 'audit_events', 'audit_vol_2'), {
          id: 'audit_vol_2',
          actorId: 'user_vol_2',
          action: 'report_created',
          targetType: 'report',
          targetId: 'rep_102',
          timestamp: new Date().toISOString()
        });
      });
    });

    // 1. Volunteer can read their own audit event by ID
    it('1. allows a volunteer to read their own audit event by ID', async () => {
      const vol1Context = testEnv.authenticatedContext('user_vol_1');
      const ownAuditRef = doc(vol1Context.firestore(), 'audit_events', 'audit_vol_1');
      await assertSucceeds(getDoc(ownAuditRef));
    });

    // 2. Volunteer cannot read another volunteer's audit event by ID
    it('2. prevents a volunteer from reading another user audit event by ID', async () => {
      const vol1Context = testEnv.authenticatedContext('user_vol_1');
      const otherAuditRef = doc(vol1Context.firestore(), 'audit_events', 'audit_vol_2');
      await assertFails(getDoc(otherAuditRef));

      const coordAuditRef = doc(vol1Context.firestore(), 'audit_events', 'audit_coord_1');
      await assertFails(getDoc(coordAuditRef));
    });

    // 3. Volunteer cannot list the global audit collection
    it('3. prevents a volunteer from listing or querying the global audit collection', async () => {
      const vol1Context = testEnv.authenticatedContext('user_vol_1');
      const auditCol = collection(vol1Context.firestore(), 'audit_events');
      await assertFails(getDocs(auditCol));
    });

    // 4. Shelter manager cannot list the global audit collection
    it('4. prevents a shelter manager from listing the global audit collection', async () => {
      const mgrContext = testEnv.authenticatedContext('shelter_mgr_1');
      const auditCol = collection(mgrContext.firestore(), 'audit_events');
      await assertFails(getDocs(auditCol));
    });

    // 5. Coordinator can read individual audit events
    it('5. allows a coordinator to read individual audit events across all actors', async () => {
      const coordContext = testEnv.authenticatedContext('coordinator_1');
      await assertSucceeds(getDoc(doc(coordContext.firestore(), 'audit_events', 'audit_vol_1')));
      await assertSucceeds(getDoc(doc(coordContext.firestore(), 'audit_events', 'audit_vol_2')));
      await assertSucceeds(getDoc(doc(coordContext.firestore(), 'audit_events', 'audit_coord_1')));
    });

    // 6. Coordinator can list audit events
    it('6. allows a coordinator to list and query the entire audit collection', async () => {
      const coordContext = testEnv.authenticatedContext('coordinator_1');
      const auditCol = collection(coordContext.firestore(), 'audit_events');
      await assertSucceeds(getDocs(auditCol));
    });

    // 7. Unauthenticated users cannot read or list audit events
    it('7. prevents unauthenticated users from reading by ID or listing audit events', async () => {
      const unauthContext = testEnv.unauthenticatedContext();
      await assertFails(getDoc(doc(unauthContext.firestore(), 'audit_events', 'audit_vol_1')));
      await assertFails(getDocs(collection(unauthContext.firestore(), 'audit_events')));
    });

    // 8. Authenticated users can create events with their own actorId
    it('8. allows authenticated users to append audit events matching their own UID', async () => {
      const vol1Context = testEnv.authenticatedContext('user_vol_1');
      const newAuditRef = doc(vol1Context.firestore(), 'audit_events', 'audit_new_1');
      await assertSucceeds(
        setDoc(newAuditRef, {
          id: 'audit_new_1',
          actorId: 'user_vol_1',
          action: 'report_created',
          targetType: 'report',
          targetId: 'rep_200',
          timestamp: new Date().toISOString()
        })
      );
    });

    // 9. Spoofed actorId creation is rejected
    it('9. prevents users from creating audit events with a spoofed actorId', async () => {
      const vol1Context = testEnv.authenticatedContext('user_vol_1');
      const spoofRef = doc(vol1Context.firestore(), 'audit_events', 'audit_spoof_1');
      await assertFails(
        setDoc(spoofRef, {
          id: 'audit_spoof_1',
          actorId: 'coordinator_1', // Spoofed UID
          action: 'allocation_approved',
          targetType: 'allocation',
          targetId: 'alloc_999',
          timestamp: new Date().toISOString()
        })
      );
    });

    // 10. Updates and deletions remain denied for everyone
    it('10. strictly forbids updates and deletions for all users including coordinators', async () => {
      const coordContext = testEnv.authenticatedContext('coordinator_1');
      const volContext = testEnv.authenticatedContext('user_vol_1');

      // Coordinator update/delete
      await assertFails(updateDoc(doc(coordContext.firestore(), 'audit_events', 'audit_coord_1'), { action: 'tampered' }));
      await assertFails(deleteDoc(doc(coordContext.firestore(), 'audit_events', 'audit_coord_1')));

      // Volunteer update/delete on own event
      await assertFails(updateDoc(doc(volContext.firestore(), 'audit_events', 'audit_vol_1'), { action: 'tampered' }));
      await assertFails(deleteDoc(doc(volContext.firestore(), 'audit_events', 'audit_vol_1')));
    });
  });

  // ==========================================
  // Phase 1B.2.2: Create-First Immutable Audit Synchronization (Live Emulator)
  // 12 Required Test Scenarios
  // ==========================================
  describe('Phase 1B.2.2: Create-First Synchronization Engine (Live Emulator)', () => {
    beforeEach(async () => {
      await db.auditLogs.clear();
      await db.syncQueue.clear();

      await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'users', 'coordinator_1'), {
          id: 'coordinator_1',
          role: 'coordinator'
        });
        await setDoc(doc(context.firestore(), 'users', 'shelter_mgr_1'), {
          id: 'shelter_mgr_1',
          role: 'shelter_manager',
          shelterId: 'shelter_hope_haven'
        });
        await setDoc(doc(context.firestore(), 'users', 'user_vol_1'), {
          id: 'user_vol_1',
          role: 'volunteer'
        });
        await setDoc(doc(context.firestore(), 'users', 'user_vol_2'), {
          id: 'user_vol_2',
          role: 'volunteer'
        });

        // Pre-seeded event authored by vol_2
        await setDoc(doc(context.firestore(), 'audit_events', 'audit_vol_2_existing'), {
          id: 'audit_vol_2_existing',
          actorId: 'user_vol_2',
          action: 'report_created',
          targetType: 'report',
          targetId: 'rep_201',
          details: { item: 'blankets', quantity: 50 },
          timestamp: new Date().toISOString()
        });
      });
    });

    // 1. Volunteer creates a new event successfully
    it('1. volunteer creates a new event successfully via create-first sync', async () => {
      const vol1Context = testEnv.authenticatedContext('user_vol_1');
      const event: AuditLogEvent = {
        id: 'vol_audit_create_1',
        timestamp: new Date().toISOString(),
        actorId: 'user_vol_1',
        actorName: 'Field Volunteer',
        actorRole: 'volunteer',
        action: 'report_created',
        targetType: 'report',
        targetId: 'rep_vol_1',
        details: { supplies: 'water', units: 100 },
        storageTier: 'local_indexeddb',
        remoteSynced: false
      };

      await db.auditLogs.add(event);
      const queueId = await enqueueSync('audit_events', 'create', event);
      const queueItem = (await db.syncQueue.get(queueId))!;

      const outcome = await syncImmutableAuditEvent(queueItem, vol1Context.firestore());
      expect(outcome).toBe('synced');

      const updatedLog = await db.auditLogs.get(event.id);
      expect(updatedLog?.remoteSynced).toBe(true);
      expect(updatedLog?.storageTier).toBe('cloud_firestore');

      const updatedQueue = await db.syncQueue.get(queueId);
      expect(updatedQueue?.status).toBe('synced');

      // Verify remote document exists on emulator
      const snap = await getDoc(doc(vol1Context.firestore(), 'audit_events', event.id));
      expect(snap.exists()).toBe(true);
      expect(snap.data()?.actorId).toBe('user_vol_1');
    });

    // 2. Shelter manager creates a new event successfully
    it('2. shelter manager creates a new event successfully via create-first sync', async () => {
      const mgrContext = testEnv.authenticatedContext('shelter_mgr_1');
      const event: AuditLogEvent = {
        id: 'mgr_audit_create_1',
        timestamp: new Date().toISOString(),
        actorId: 'shelter_mgr_1',
        actorName: 'Shelter Manager Hope',
        actorRole: 'shelter_manager',
        action: 'inventory_adjusted',
        targetType: 'shelter',
        targetId: 'shelter_hope_haven',
        details: { item: 'cots', delta: 25 },
        storageTier: 'local_indexeddb',
        remoteSynced: false
      };

      await db.auditLogs.add(event);
      const queueId = await enqueueSync('audit_events', 'create', event);
      const queueItem = (await db.syncQueue.get(queueId))!;

      const outcome = await syncImmutableAuditEvent(queueItem, mgrContext.firestore());
      expect(outcome).toBe('synced');

      const updatedLog = await db.auditLogs.get(event.id);
      expect(updatedLog?.remoteSynced).toBe(true);

      const snap = await getDoc(doc(mgrContext.firestore(), 'audit_events', event.id));
      expect(snap.exists()).toBe(true);
      expect(snap.data()?.actorId).toBe('shelter_mgr_1');
    });

    // 3. Coordinator creates a valid event successfully, subject to existing authorization rules
    it('3. coordinator creates a valid event successfully, subject to authorization rules', async () => {
      const coordContext = testEnv.authenticatedContext('coordinator_1');
      const event: AuditLogEvent = {
        id: 'coord_audit_create_1',
        timestamp: new Date().toISOString(),
        actorId: 'coordinator_1',
        actorName: 'Lead Coordinator',
        actorRole: 'coordinator',
        action: 'allocation_approved',
        targetType: 'allocation',
        targetId: 'alloc_001',
        details: { approvedAmount: 50 },
        storageTier: 'local_indexeddb',
        remoteSynced: false
      };

      await db.auditLogs.add(event);
      const queueId = await enqueueSync('audit_events', 'create', event);
      const queueItem = (await db.syncQueue.get(queueId))!;

      const outcome = await syncImmutableAuditEvent(queueItem, coordContext.firestore());
      expect(outcome).toBe('synced');

      const updatedLog = await db.auditLogs.get(event.id);
      expect(updatedLog?.remoteSynced).toBe(true);

      const snap = await getDoc(doc(coordContext.firestore(), 'audit_events', event.id));
      expect(snap.exists()).toBe(true);
      expect(snap.data()?.actorId).toBe('coordinator_1');
    });

    // 4. Volunteer recovers an identical previously created event after a simulated lost acknowledgement
    it('4. volunteer recovers an identical previously created event after simulated lost acknowledgement', async () => {
      const vol1Context = testEnv.authenticatedContext('user_vol_1');
      const event: AuditLogEvent = {
        id: 'vol_audit_lost_ack_1',
        timestamp: '2026-11-27T10:00:00.000Z',
        actorId: 'user_vol_1',
        actorName: 'Field Volunteer',
        actorRole: 'volunteer',
        action: 'report_created',
        targetType: 'report',
        targetId: 'rep_lost_1',
        details: { rations: 100 },
        storageTier: 'local_indexeddb',
        remoteSynced: false
      };

      // 1. Initial create on emulator
      await setDoc(doc(vol1Context.firestore(), 'audit_events', event.id), {
        id: event.id,
        timestamp: event.timestamp,
        actorId: event.actorId,
        actorName: event.actorName,
        actorRole: event.actorRole,
        action: event.action,
        targetType: event.targetType,
        targetId: event.targetId,
        details: event.details,
        _idempotencyKey: `audit_events_create_${event.id}_v1`,
        _syncedAt: new Date().toISOString()
      });

      // 2. Simulate local unacknowledged state
      await db.auditLogs.add(event);
      const queueId = await enqueueSync('audit_events', 'create', event);
      const queueItem = (await db.syncQueue.get(queueId))!;

      // 3. Run create-first sync: setDoc fails because doc exists, getDoc reads own doc, validates identical, acknowledges
      const outcome = await syncImmutableAuditEvent(queueItem, vol1Context.firestore());
      expect(outcome).toBe('synced');

      const updatedLog = await db.auditLogs.get(event.id);
      expect(updatedLog?.remoteSynced).toBe(true);
      expect(updatedLog?.storageTier).toBe('cloud_firestore');

      const updatedQueue = await db.syncQueue.get(queueId);
      expect(updatedQueue?.status).toBe('synced');
    });

    // 5. Shelter manager recovers their own identical event
    it('5. shelter manager recovers their own identical event after simulated lost acknowledgement', async () => {
      const mgrContext = testEnv.authenticatedContext('shelter_mgr_1');
      const event: AuditLogEvent = {
        id: 'mgr_audit_lost_ack_1',
        timestamp: '2026-11-27T10:30:00.000Z',
        actorId: 'shelter_mgr_1',
        actorName: 'Shelter Manager Hope',
        actorRole: 'shelter_manager',
        action: 'inventory_adjusted',
        targetType: 'shelter',
        targetId: 'shelter_hope_haven',
        details: { blankets: 40 },
        storageTier: 'local_indexeddb',
        remoteSynced: false
      };

      // 1. Seed existing event on emulator
      await setDoc(doc(mgrContext.firestore(), 'audit_events', event.id), {
        id: event.id,
        timestamp: event.timestamp,
        actorId: event.actorId,
        actorName: event.actorName,
        actorRole: event.actorRole,
        action: event.action,
        targetType: event.targetType,
        targetId: event.targetId,
        details: event.details,
        _idempotencyKey: `audit_events_create_${event.id}_v1`,
        _syncedAt: new Date().toISOString()
      });

      // 2. Simulate lost ack locally
      await db.auditLogs.add(event);
      const queueId = await enqueueSync('audit_events', 'create', event);
      const queueItem = (await db.syncQueue.get(queueId))!;

      // 3. Sync recovers own identical event
      const outcome = await syncImmutableAuditEvent(queueItem, mgrContext.firestore());
      expect(outcome).toBe('synced');

      const updatedLog = await db.auditLogs.get(event.id);
      expect(updatedLog?.remoteSynced).toBe(true);
    });

    // 6. Different existing content is never overwritten
    it('6. different existing content is never overwritten and flags conflict', async () => {
      const vol1Context = testEnv.authenticatedContext('user_vol_1');
      const originalTimestamp = '2026-11-27T08:00:00.000Z';
      const eventId = 'audit_existing_content_1';

      // 1. Seed original event on emulator
      await setDoc(doc(vol1Context.firestore(), 'audit_events', eventId), {
        id: eventId,
        timestamp: originalTimestamp,
        actorId: 'user_vol_1',
        action: 'report_created',
        targetType: 'report',
        targetId: 'rep_orig_1',
        details: { original: true, items: 10 },
        _idempotencyKey: `audit_events_create_${eventId}_v1`
      });

      // 2. Attempt to sync differing content with the same ID
      const conflictingEvent: AuditLogEvent = {
        id: eventId,
        timestamp: '2026-11-27T09:00:00.000Z',
        actorId: 'user_vol_1',
        actorName: 'Field Volunteer',
        actorRole: 'volunteer',
        action: 'allocation_approved', // Tampered action
        targetType: 'allocation',
        targetId: 'alloc_tampered',
        details: { tampered: true },
        storageTier: 'local_indexeddb',
        remoteSynced: false
      };

      await db.auditLogs.add(conflictingEvent);
      const queueId = await enqueueSync('audit_events', 'create', conflictingEvent);
      const queueItem = (await db.syncQueue.get(queueId))!;

      const outcome = await syncImmutableAuditEvent(queueItem, vol1Context.firestore());
      expect(outcome).toBe('conflict');

      const updatedQueue = await db.syncQueue.get(queueId);
      expect(updatedQueue?.status).toBe('conflict');
      expect(updatedQueue?.error).toContain('differing content');

      // Crucial: Remote document was NOT overwritten
      const snap = await getDoc(doc(vol1Context.firestore(), 'audit_events', eventId));
      expect(snap.data()?.action).toBe('report_created');
      expect(snap.data()?.details?.original).toBe(true);
    });

    // 7. Cross-user event contents remain inaccessible
    it('7. cross-user event contents remain inaccessible to non-authors and non-coordinators', async () => {
      const vol1Context = testEnv.authenticatedContext('user_vol_1');
      const mgrContext = testEnv.authenticatedContext('shelter_mgr_1');

      // Volunteer 1 attempts to read Volunteer 2's event
      await assertFails(getDoc(doc(vol1Context.firestore(), 'audit_events', 'audit_vol_2_existing')));

      // Shelter Manager attempts to read Volunteer 2's event
      await assertFails(getDoc(doc(mgrContext.firestore(), 'audit_events', 'audit_vol_2_existing')));
    });

    // 8. A cross-user event collision does not produce false synchronization success
    it('8. a cross-user event collision does not produce false synchronization success', async () => {
      const vol1Context = testEnv.authenticatedContext('user_vol_1');

      // Volunteer 1 attempts to sync an event with ID 'audit_vol_2_existing' (authored by vol 2)
      const collisionEvent: AuditLogEvent = {
        id: 'audit_vol_2_existing',
        timestamp: new Date().toISOString(),
        actorId: 'user_vol_1',
        actorName: 'Field Volunteer',
        actorRole: 'volunteer',
        action: 'report_created',
        targetType: 'report',
        targetId: 'rep_collide',
        details: {},
        storageTier: 'local_indexeddb',
        remoteSynced: false
      };

      await db.auditLogs.add(collisionEvent);
      const queueId = await enqueueSync('audit_events', 'create', collisionEvent);
      const queueItem = (await db.syncQueue.get(queueId))!;

      // setDoc fails because doc exists (update prohibited) and actorId mismatch
      // getDoc fails with permission-denied because doc belongs to vol 2
      // Step D handles permission-denied, throws error, never marks synced or conflict
      let threw = false;
      try {
        await syncImmutableAuditEvent(queueItem, vol1Context.firestore());
      } catch (err: any) {
        threw = true;
        expect(err.message).toContain('remote verification was denied');
        await db.syncQueue.update(queueId, {
          status: 'failed',
          error: err.message
        });
      }

      expect(threw).toBe(true);

      // Local log remains un-synced
      const localLog = await db.auditLogs.get(collisionEvent.id);
      expect(localLog?.remoteSynced).toBe(false);

      // Queue item is marked failed (not synced, not conflict)
      const updatedQueue = await db.syncQueue.get(queueId);
      expect(updatedQueue?.status).toBe('failed');
      expect(updatedQueue?.status).not.toBe('synced');
      expect(updatedQueue?.status).not.toBe('conflict');
    });

    // 9. Concurrent creation is handled correctly
    it('9. concurrent creation is handled correctly with identical payload acknowledged', async () => {
      const vol1ContextA = testEnv.authenticatedContext('user_vol_1');
      const vol1ContextB = testEnv.authenticatedContext('user_vol_1');

      const event: AuditLogEvent = {
        id: 'concurrent_event_100',
        timestamp: '2026-11-27T11:00:00.000Z',
        actorId: 'user_vol_1',
        actorName: 'Field Volunteer',
        actorRole: 'volunteer',
        action: 'report_created',
        targetType: 'report',
        targetId: 'rep_concurrent_1',
        details: { batch: 'A' },
        storageTier: 'local_indexeddb',
        remoteSynced: false
      };

      await db.auditLogs.add(event);
      const queueIdA = await enqueueSync('audit_events', 'create', event);
      const queueItemA = (await db.syncQueue.get(queueIdA))!;

      // Client A creates first
      const outcomeA = await syncImmutableAuditEvent(queueItemA, vol1ContextA.firestore());
      expect(outcomeA).toBe('synced');

      // Client B attempts concurrently with identical payload
      const queueIdB = await enqueueSync('audit_events', 'create', event);
      const queueItemB = (await db.syncQueue.get(queueIdB))!;

      const outcomeB = await syncImmutableAuditEvent(queueItemB, vol1ContextB.firestore());
      expect(outcomeB).toBe('synced');

      // Only one document in remote storage
      const snap = await getDoc(doc(vol1ContextA.firestore(), 'audit_events', event.id));
      expect(snap.exists()).toBe(true);
      expect(snap.data()?.details?.batch).toBe('A');
    });

    // 10. Updates and deletions remain prohibited
    it('10. updates and deletions remain strictly prohibited on existing events', async () => {
      const vol1Context = testEnv.authenticatedContext('user_vol_1');
      const mgrContext = testEnv.authenticatedContext('shelter_mgr_1');
      const coordContext = testEnv.authenticatedContext('coordinator_1');

      const targetDocRefVol = doc(vol1Context.firestore(), 'audit_events', 'audit_vol_2_existing');
      const targetDocRefMgr = doc(mgrContext.firestore(), 'audit_events', 'audit_vol_2_existing');
      const targetDocRefCoord = doc(coordContext.firestore(), 'audit_events', 'audit_vol_2_existing');

      await assertFails(updateDoc(targetDocRefVol, { action: 'hacked' }));
      await assertFails(deleteDoc(targetDocRefVol));

      await assertFails(updateDoc(targetDocRefMgr, { action: 'hacked' }));
      await assertFails(deleteDoc(targetDocRefMgr));

      await assertFails(updateDoc(targetDocRefCoord, { action: 'hacked' }));
      await assertFails(deleteDoc(targetDocRefCoord));
    });

    // 11. Volunteers cannot list the global audit collection
    it('11. volunteers and shelter managers cannot list or query the global audit collection', async () => {
      const vol1Context = testEnv.authenticatedContext('user_vol_1');
      const mgrContext = testEnv.authenticatedContext('shelter_mgr_1');

      await assertFails(getDocs(collection(vol1Context.firestore(), 'audit_events')));
      await assertFails(getDocs(collection(mgrContext.firestore(), 'audit_events')));
    });

    // 12. Coordinators retain authorized audit access
    it('12. coordinators retain authorized access to read individual events and list the audit collection', async () => {
      const coordContext = testEnv.authenticatedContext('coordinator_1');

      // Read individual cross-user event
      await assertSucceeds(getDoc(doc(coordContext.firestore(), 'audit_events', 'audit_vol_2_existing')));

      // List global collection
      const listSnap = await getDocs(collection(coordContext.firestore(), 'audit_events'));
      expect(listSnap.docs.length).toBeGreaterThan(0);
    });
  });

  // ==========================================
  // Relief Reports Collection & Numeric Integrity Validation
  // ==========================================
  describe('Relief Reports Collection & Numeric Integrity Validation', () => {
    beforeEach(async () => {
      await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'users', 'user_vol_1'), {
          id: 'user_vol_1',
          role: 'volunteer'
        });
        await setDoc(doc(context.firestore(), 'users', 'user_vol_2'), {
          id: 'user_vol_2',
          role: 'volunteer'
        });
        await setDoc(doc(context.firestore(), 'users', 'manager_hope'), {
          id: 'manager_hope',
          role: 'shelter_manager',
          shelterId: 'shelter_hope_haven'
        });
        await setDoc(doc(context.firestore(), 'users', 'coordinator_1'), {
          id: 'coordinator_1',
          role: 'coordinator'
        });
      });
    });

    it('allows a volunteer to create a report with a valid positive finite quantity', async () => {
      const volContext = testEnv.authenticatedContext('user_vol_1');
      const reportRef = doc(volContext.firestore(), 'reports', 'rep_valid_1');

      await assertSucceeds(
        setDoc(reportRef, {
          id: 'rep_valid_1',
          reporterId: 'user_vol_1',
          item: 'water purification tablets',
          category: 'water',
          quantity: 100,
          unit: 'boxes',
          urgency: 'high',
          status: 'pending_sync',
          createdAt: new Date().toISOString()
        })
      );
    });

    it('rejects report creation when quantity is 0', async () => {
      const volContext = testEnv.authenticatedContext('user_vol_1');
      const reportRef = doc(volContext.firestore(), 'reports', 'rep_zero_qty');

      await assertFails(
        setDoc(reportRef, {
          id: 'rep_zero_qty',
          reporterId: 'user_vol_1',
          item: 'water purification tablets',
          category: 'water',
          quantity: 0,
          unit: 'boxes',
          urgency: 'high',
          status: 'pending_sync',
          createdAt: new Date().toISOString()
        })
      );
    });

    it('rejects report creation when quantity is negative', async () => {
      const volContext = testEnv.authenticatedContext('user_vol_1');
      const reportRef = doc(volContext.firestore(), 'reports', 'rep_neg_qty');

      await assertFails(
        setDoc(reportRef, {
          id: 'rep_neg_qty',
          reporterId: 'user_vol_1',
          item: 'water purification tablets',
          category: 'water',
          quantity: -15,
          unit: 'boxes',
          urgency: 'high',
          status: 'pending_sync',
          createdAt: new Date().toISOString()
        })
      );
    });

    it('rejects report creation when quantity is null (unconfirmed / ambiguous draft)', async () => {
      const volContext = testEnv.authenticatedContext('user_vol_1');
      const reportRef = doc(volContext.firestore(), 'reports', 'rep_null_qty');

      await assertFails(
        setDoc(reportRef, {
          id: 'rep_null_qty',
          reporterId: 'user_vol_1',
          item: 'water purification tablets',
          category: 'water',
          quantity: null,
          unit: 'boxes',
          urgency: 'high',
          status: 'pending_sync',
          createdAt: new Date().toISOString()
        })
      );
    });

    it('rejects report creation when quantity is string-coerced or non-numeric', async () => {
      const volContext = testEnv.authenticatedContext('user_vol_1');
      const reportRef = doc(volContext.firestore(), 'reports', 'rep_str_qty');

      await assertFails(
        setDoc(reportRef, {
          id: 'rep_str_qty',
          reporterId: 'user_vol_1',
          item: 'water purification tablets',
          category: 'water',
          quantity: '100',
          unit: 'boxes',
          urgency: 'high',
          status: 'pending_sync',
          createdAt: new Date().toISOString()
        })
      );
    });

    it('rejects report creation with Infinity via security rules numeric bound check', async () => {
      const volContext = testEnv.authenticatedContext('user_vol_1');
      const reportRef = doc(volContext.firestore(), 'reports', 'rep_infinity_qty');

      await assertFails(
        setDoc(reportRef, {
          id: 'rep_infinity_qty',
          reporterId: 'user_vol_1',
          item: 'water purification tablets',
          category: 'water',
          quantity: Infinity,
          unit: 'boxes',
          urgency: 'high',
          status: 'pending_sync',
          createdAt: new Date().toISOString()
        })
      );
    });

    it('allows a volunteer author to update their own draft report with a valid finite quantity', async () => {
      const volContext = testEnv.authenticatedContext('user_vol_1');
      const reportRef = doc(volContext.firestore(), 'reports', 'rep_draft_own');

      // Create initial draft
      await setDoc(reportRef, {
        id: 'rep_draft_own',
        reporterId: 'user_vol_1',
        item: 'blankets',
        category: 'shelter',
        quantity: 50,
        unit: 'pieces',
        urgency: 'medium',
        status: 'draft',
        createdAt: new Date().toISOString()
      });

      // Update draft with new valid quantity
      await assertSucceeds(
        updateDoc(reportRef, {
          quantity: 75,
          lastModified: new Date().toISOString()
        })
      );
    });

    it('rejects report update with Infinity for a coordinator', async () => {
      const coordContext = testEnv.authenticatedContext('coordinator_1');
      const reportRef = doc(coordContext.firestore(), 'reports', 'rep_coord_target');

      // Seed report
      await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'reports', 'rep_coord_target'), {
          id: 'rep_coord_target',
          reporterId: 'user_vol_1',
          item: 'rations',
          category: 'food',
          quantity: 100,
          unit: 'boxes',
          urgency: 'high',
          status: 'validated'
        });
      });

      await assertFails(
        updateDoc(reportRef, {
          quantity: Infinity
        })
      );
    });

    it('rejects report update with zero or negative quantity for a coordinator', async () => {
      const coordContext = testEnv.authenticatedContext('coordinator_1');
      const reportRef = doc(coordContext.firestore(), 'reports', 'rep_coord_target_zero');

      await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'reports', 'rep_coord_target_zero'), {
          id: 'rep_coord_target_zero',
          reporterId: 'user_vol_1',
          item: 'rations',
          category: 'food',
          quantity: 100,
          unit: 'boxes',
          urgency: 'high',
          status: 'validated'
        });
      });

      await assertFails(
        updateDoc(reportRef, {
          quantity: 0
        })
      );

      await assertFails(
        updateDoc(reportRef, {
          quantity: -10
        })
      );
    });

    it('allows a coordinator to perform legitimate status triage on an existing report', async () => {
      const coordContext = testEnv.authenticatedContext('coordinator_1');
      const reportRef = doc(coordContext.firestore(), 'reports', 'rep_coord_triage');

      await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'reports', 'rep_coord_triage'), {
          id: 'rep_coord_triage',
          reporterId: 'user_vol_1',
          item: 'rations',
          category: 'food',
          quantity: 100,
          unit: 'boxes',
          urgency: 'high',
          status: 'validated'
        });
      });

      await assertSucceeds(
        updateDoc(reportRef, {
          status: 'triaged',
          lastModified: new Date().toISOString()
        })
      );
    });

    it('enforces volunteer author restrictions (cannot update another author report or synced report)', async () => {
      const vol2Context = testEnv.authenticatedContext('user_vol_2');
      const reportRefOther = doc(vol2Context.firestore(), 'reports', 'rep_author_vol1');

      await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'reports', 'rep_author_vol1'), {
          id: 'rep_author_vol1',
          reporterId: 'user_vol_1',
          item: 'rations',
          category: 'food',
          quantity: 100,
          unit: 'boxes',
          urgency: 'high',
          status: 'draft'
        });
      });

      // Vol 2 trying to update Vol 1's report
      await assertFails(
        updateDoc(reportRefOther, {
          quantity: 80
        })
      );

      // Vol 1 trying to update once status is validated / synced
      const vol1Context = testEnv.authenticatedContext('user_vol_1');
      const reportRefValidated = doc(vol1Context.firestore(), 'reports', 'rep_validated_imm');
      await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'reports', 'rep_validated_imm'), {
          id: 'rep_validated_imm',
          reporterId: 'user_vol_1',
          item: 'water',
          category: 'water',
          quantity: 100,
          unit: 'bottles',
          urgency: 'high',
          status: 'validated'
        });
      });

      await assertFails(
        updateDoc(reportRefValidated, {
          quantity: 120
        })
      );
    });

    it('prevents a shelter manager from mutating report quantity but allows permitted status triage', async () => {
      const mgrContext = testEnv.authenticatedContext('manager_hope');
      const reportRef = doc(mgrContext.firestore(), 'reports', 'rep_mgr_target');

      await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'reports', 'rep_mgr_target'), {
          id: 'rep_mgr_target',
          reporterId: 'user_vol_1',
          item: 'rations',
          category: 'food',
          quantity: 100,
          unit: 'boxes',
          urgency: 'high',
          status: 'validated'
        });
      });

      // Shelter manager attempting to mutate quantity
      await assertFails(
        updateDoc(reportRef, {
          quantity: 200
        })
      );

      // Shelter manager updating permitted triage status
      await assertSucceeds(
        updateDoc(reportRef, {
          status: 'triaged',
          lastModified: new Date().toISOString()
        })
      );
    });
  });
});
