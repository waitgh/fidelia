// A church session: an unlocked, decrypted database plus where it is stored.
// Saving = integrity check → export → encrypt → upload. Plaintext never leaves the browser.
import { eq } from 'drizzle-orm';
import { users } from '../../db/schema';
import { openDatabase, exportDatabase, type OpenedDb } from '../data/db';
import { updateSetting } from '../data/settings';
import { createCategory } from '../data/categories';
import { writeAudit } from '../data/auditLog';
import { hasLockStore, type LockInfo, type StorageAdapter } from '../storage/types';
import { acquireLock, renewLock, releaseLock, HEARTBEAT_MS } from './lock';
import * as E from '../crypto/envelope';
import { AuthExpiredError } from '../storage/googleDrive';

/** Where a not-yet-uploaded encrypted save is parked. Injected so tests can run without IndexedDB. */
export interface PendingStore {
  get(churchId: string): Promise<{ file: Uint8Array; savedAt: string } | null>;
  set(churchId: string, p: { file: Uint8Array; savedAt: string } | null): Promise<void>;
}
const memoryPending = new Map<string, { file: Uint8Array; savedAt: string }>();
export let pendingStore: PendingStore = {
  get: async (id) => memoryPending.get(id) ?? null,
  set: async (id, p) => { if (p) memoryPending.set(id, p); else memoryPending.delete(id); },
};
export const setPendingStore = (s: PendingStore) => { pendingStore = s; };

export type Role = 'admin' | 'bookkeeper' | 'viewer';
export interface Member {
  username: string;
  displayName: string;
  role: Role;
}

/** Opens a plain SQLite file from the old app (or a new empty database). */
/** Fund categories a brand-new church starts with (renamable later in Categories). */
export const DEFAULT_CATEGORIES = ['General', 'Building', 'Mercy', 'Mission'];

async function openPlainImport(bytes?: Uint8Array): Promise<OpenedDb> {
  if (!bytes) return openDatabase();
  const head = new TextDecoder().decode(bytes.subarray(0, 15));
  if (head !== 'SQLite format 3') {
    throw new Error('This file is still encrypted or is not a database. Export a plain copy with scripts/export-old-db.mjs first.');
  }
  const opened = await openDatabase(bytes);
  if (opened.readOnly) throw new Error('This database is from a newer app version.');
  for (const t of ['donors', 'offerings', 'batches', 'categories']) {
    if (!opened.raw.exec(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='${t}'`).length) {
      throw new Error('This does not look like a Fidelia Ledger database.');
    }
  }
  return opened;
}

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error';

/**
 * This tab's edit-lock token, parked in sessionStorage while the page goes away (refresh, sign-out)
 * so the next session in the same tab reclaims its own lock instead of reporting "you have this
 * open in another window". It is taken out again as soon as the lock is held, so a duplicated tab
 * (which copies sessionStorage) doesn't inherit it and become a second editor.
 */
const TAB_LOCK_TOKEN = 'fidelia.lockToken';
function takeTabLockToken(): string | undefined {
  try { const t = sessionStorage.getItem(TAB_LOCK_TOKEN) ?? undefined; sessionStorage.removeItem(TAB_LOCK_TOKEN); return t; } catch { return undefined; }
}
function parkTabLockToken(token: string) {
  try { sessionStorage.setItem(TAB_LOCK_TOKEN, token); } catch { /* not in a browser */ }
}
function clearTabLockToken() {
  try { sessionStorage.removeItem(TAB_LOCK_TOKEN); } catch { /* not in a browser */ }
}

const LOCK_OWNER = 'lock-owner';
const LOCK_USER = 'lock-user';

export class Church {
  private dirty = false;
  private saving: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<(s: SaveState, err?: unknown) => void>();
  state: SaveState = 'saved';
  /** Set when someone else holds the edit lock: this session is read-only. */
  lockedBy: LockInfo | null = null;
  private lock: LockInfo | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  /** Lock settle delay; tests set 0. */
  static lockSettleMs = 1500;
  lastError: unknown = null;

  private constructor(
    public adapter: StorageAdapter,
    private unlocked: E.Unlocked,
    public opened: OpenedDb,
    /** null when unlocked with the recovery key and no user picked yet. */
    public user: Member | null,
    public saveDelayMs = 1500,
  ) {}

  get churchId() { return this.unlocked.header.churchId; }
  get isAdmin() { return this.user?.role === 'admin'; }

  /**
   * Roles can't be enforced by a server, so the session refuses here too (defence in depth;
   * the real barrier for viewers is a view-only share of the church file/folder).
   */
  private requireAdmin() {
    if (!this.isAdmin) throw new Error('Only an admin can do this.');
  }
  /** Set while a viewer saves a change to their own sign-in (joining with an invite, new password). */
  private ownSignInChange = false;
  get readOnly() { return this.opened.readOnly || this.user?.role === 'viewer' || this.lockedBy !== null; }

  private taking: Promise<boolean> | null = null;

  /** A lock record with the owner's name decrypted for display. */
  private async readable(l: LockInfo | null): Promise<LockInfo | null> {
    if (!l) return null;
    const user = l.user ? (await E.openString(this.unlocked, l.user, LOCK_USER, '')) || undefined : undefined;
    return { ...l, owner: await E.openString(this.unlocked, l.owner, LOCK_OWNER), user };
  }

  /** The edit lock is held by this same member in another window, tab or device. */
  get lockedByMe(): boolean {
    return !!this.lockedBy?.user && this.lockedBy.user === this.user?.username;
  }

  /**
   * Same member, other window: become the editor here. The other window notices on its next
   * heartbeat (within a minute) and turns read-only; changes it had not saved yet are not saved.
   */
  takeOverFromMyOtherWindow(): Promise<boolean> {
    if (!this.lockedByMe) return Promise.resolve(false);
    this.taking ??= this.tryTakeLock(true).finally(() => { this.taking = null; });
    return this.taking;
  }

  /**
   * Tries to become the editor. Safe to call again (e.g. "Try again" button). Overlapping calls
   * (button + the 30 s auto-retry) share one attempt; otherwise the second would see the
   * first one's fresh lock and report ourselves as the other editor.
   */
  takeLock(): Promise<boolean> {
    this.taking ??= this.tryTakeLock().finally(() => { this.taking = null; });
    return this.taking;
  }

  private async tryTakeLock(force = false): Promise<boolean> {
    if (!hasLockStore(this.adapter) || this.opened.readOnly || this.user?.role === 'viewer') return true;
    const store = this.adapter;
    // The editor's name is stored encrypted, so only members can read who is editing.
    const owner = await E.sealString(this.unlocked, this.user?.displayName ?? 'Someone', LOCK_OWNER);
    const user = this.user ? await E.sealString(this.unlocked, this.user.username, LOCK_USER) : undefined;
    const r = await acquireLock(store, owner, { settleMs: Church.lockSettleMs, token: this.lock?.token ?? takeTabLockToken(), user, force });
    if (!r.ok) {
      this.lockedBy = await this.readable(r.holder);
      this.setState(this.state);
      return false;
    }
    this.lock = r.lock;
    const wasLockedOut = this.lockedBy !== null;
    this.lockedBy = null;
    if (wasLockedOut) {
      // The other editor may have saved since we opened: start from the latest file.
      const file = await this.adapter.load();
      if (file) {
        const fresh = await openDatabase(await E.decryptFile(this.unlocked, file));
        this.opened.raw.close();
        this.opened = fresh;
      }
    }
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = setInterval(() => {
      if (!this.lock) return;
      renewLock(store, this.lock).then((next) => {
        if (next) { this.lock = next; clearTabLockToken(); return; }
        this.lock = null;
        void store.readLock().then((h) => this.readable(h)).then((h) => { this.lockedBy = h; this.setState(this.state); });
      }).catch(() => { /* offline: keep trying; the lock may expire */ });
    }, HEARTBEAT_MS);
    this.setState(this.state);
    return true;
  }

  static async create(
    adapter: StorageAdapter,
    p: { churchName: string; username: string; displayName: string; password: string; importBytes?: Uint8Array },
  ): Promise<{ church: Church; recoveryKey: string }> {
    if ((await adapter.load()) !== null) throw new Error('A church file already exists here');
    const opened = await openPlainImport(p.importBytes);
    const { unlocked, recoveryKey } = await E.createChurchKeys(p.username, p.password);
    const member: Member = { username: p.username.trim(), displayName: p.displayName.trim() || p.username.trim(), role: 'admin' };
    const hint = await E.usernameHint(unlocked.header.churchId, member.username);
    // Imported users keep their names and roles but have no password until an admin sets one.
    opened.db.update(users).set({ passwordHash: '' }).run();
    const existing = opened.db.select().from(users).where(eq(users.username, member.username)).get();
    if (existing) opened.db.update(users).set({ ...member, isActive: true, passwordHash: hint }).where(eq(users.id, existing.id)).run();
    else opened.db.insert(users).values({ ...member, passwordHash: hint }).run();
    if (p.churchName) updateSetting(opened.db, 'churchName', p.churchName);
    if (!p.importBytes) for (const name of DEFAULT_CATEGORIES) createCategory(opened.db, { name });
    const church = new Church(adapter, unlocked, opened, member);
    await church.saveNow();
    await church.takeLock().catch(() => {});
    return { church, recoveryKey };
  }

  /**
   * Puts a downloaded backup (.fidelia) at an empty storage location, byte for byte. The file
   * carries its own members, password slots, recovery key and invites, so everyone signs in
   * there with the same password. No password is needed here; the file stays encrypted.
   * The old copy (wherever the backup came from) is left alone: deleting it is the user's job.
   */
  static async restoreBackup(adapter: StorageAdapter, bytes: Uint8Array): Promise<void> {
    try { E.readHeader(bytes); } catch (e) {
      if (e instanceof E.NotAChurchFileError) throw new Error('This is not a Fidelia backup file. Choose the .fidelia file from Data & Backup → Download encrypted backup.');
      throw e;
    }
    if ((await adapter.load()) !== null) throw new Error('There is already a church file there. Go back and choose another name or folder.');
    await adapter.save(bytes);
    const back = await adapter.load();
    if (!back || back.length !== bytes.length || !back.every((b, i) => b === bytes[i])) {
      throw new Error('The backup could not be saved there correctly. Try again.');
    }
  }

  /** Loads the stored file, preferring a parked (not yet uploaded) save of the same church. */
  private static async loadFile(adapter: StorageAdapter) {
    const file = await adapter.load();
    if (!file) throw new Error('No church file found at this location');
    const pending = await pendingStore.get(E.readHeader(file).churchId);
    return pending ? pending.file : file;
  }

  /** Uploads a parked save of this church, if there is one. */
  private async uploadPendingIfAny() {
    if (await pendingStore.get(this.churchId)) await this.saveNow();
  }

  static async unlock(adapter: StorageAdapter, username: string, password: string): Promise<Church> {
    const file = await Church.loadFile(adapter);
    const unlocked = await E.unlockWithPassword(E.readHeader(file), username, password);
    return Church.openAs(adapter, unlocked, file, username);
  }

  /**
   * Re-opens the church after a page refresh with a data key kept for this tab (see resume.ts),
   * without the password. Refused if the member was removed or deactivated in the meantime.
   */
  static async resume(adapter: StorageAdapter, dataKey: Uint8Array, username: string): Promise<Church> {
    const file = await Church.loadFile(adapter);
    const header = E.readHeader(file);
    const hint = await E.usernameHint(header.churchId, username);
    if (!header.keyslots.some((s) => s.kind === 'password' && s.hint === hint)) throw new E.WrongPasswordError();
    return Church.openAs(adapter, { header, dataKey: dataKey.slice() }, file, username);
  }

  /** Copy of the data key, for keeping this tab signed in across a refresh. */
  dataKeyForResume(): Uint8Array { return this.unlocked.dataKey.slice(); }

  private static async openAs(adapter: StorageAdapter, unlocked: E.Unlocked, file: Uint8Array, username: string): Promise<Church> {
    const opened = await openDatabase(await E.decryptFile(unlocked, file));
    const row = opened.db.select().from(users).where(eq(users.username, username.trim())).get()
      ?? opened.db.select().from(users).all().find((u) => u.username.toLowerCase() === username.trim().toLowerCase());
    if (!row || !row.isActive) {
      opened.raw.close();
      throw new E.WrongPasswordError();
    }
    const church = new Church(adapter, unlocked, opened, { username: row.username, displayName: row.displayName, role: row.role as Role });
    await church.takeLock().catch(() => {});
    if (!church.readOnly) await church.uploadPendingIfAny().catch(() => {});
    return church;
  }

  static async unlockWithRecoveryKey(adapter: StorageAdapter, recoveryKey: string): Promise<Church> {
    const file = await Church.loadFile(adapter);
    const unlocked = await E.unlockWithRecoveryKey(E.readHeader(file), recoveryKey);
    const opened = await openDatabase(await E.decryptFile(unlocked, file));
    return new Church(adapter, unlocked, opened, null); // takes the lock in claimAsAdmin
  }

  /** Set after unlocking with an invite code, until `acceptInvite`. */
  private invite: E.KeySlot | null = null;

  /** Opens the church with an invite code; then call `acceptInvite` with the new member's details. */
  static async unlockWithInvite(adapter: StorageAdapter, code: string): Promise<Church> {
    const file = await Church.loadFile(adapter);
    const { unlocked, slot } = await E.unlockWithInvite(E.readHeader(file), code);
    const opened = await openDatabase(await E.decryptFile(unlocked, file));
    const church = new Church(adapter, unlocked, opened, null);
    church.invite = slot;
    return church;
  }

  get inviteRole(): Role | null { return (this.invite?.role as Role) ?? null; }

  /** Joins with the invite: adds the member with the invite's role and uses up the invite. */
  async acceptInvite(username: string, displayName: string, password: string) {
    const slot = this.invite;
    if (!slot) throw new Error('No invite');
    const name = username.trim();
    if (!name || /\s/.test(name)) throw new Error('Choose a sign-in name without spaces');
    const taken = this.opened.db.select().from(users).all()
      .some((u) => u.isActive && u.username.toLowerCase() === name.toLowerCase());
    if (taken) throw new Error('That sign-in name is already used. Choose another.');
    const m: Member = { username: name, displayName: displayName.trim() || name, role: (slot.role as Role) ?? 'viewer' };
    this.user = m;
    await this.takeLock().catch(() => {});
    if (this.lockedBy) { this.user = null; throw new Error(`${this.lockedBy.owner} is using the church right now. Ask them to sign out, then try again.`); }
    this.unlocked = { ...this.unlocked, header: E.removeSlot(this.unlocked, slot.id) };
    this.invite = null;
    this.audit('accept_invite', `${name} (${m.role})`);
    await this.setMember(m, password);
  }

  /** Admin: creates a one-time invite code for a new member with this role. */
  async createInvite(role: Role): Promise<string> {
    this.requireAdmin();
    const { header, code } = await E.createInvite(this.unlocked, role);
    this.unlocked = { ...this.unlocked, header };
    this.audit('invite_member', role);
    await this.saveNow();
    return code;
  }

  listInvites(now = Date.now()): { id: string; role: Role; expires: number; expired: boolean }[] {
    return this.unlocked.header.keyslots.filter((s) => s.kind === 'invite')
      .map((s) => ({ id: s.id, role: s.role as Role, expires: s.expires ?? 0, expired: (s.expires ?? 0) < now }));
  }

  async revokeInvite(id: string) {
    this.requireAdmin();
    this.unlocked = { ...this.unlocked, header: E.removeSlot(this.unlocked, id) };
    this.audit('revoke_invite');
    await this.saveNow();
  }

  private audit(action: string, detail?: string) {
    writeAudit(this.opened.db, { username: this.user?.displayName ?? 'recovery key', action, resource: 'member', detail });
  }

  // ---------- members ----------
  listMembers(): (Member & { isActive: boolean; hasPassword: boolean })[] {
    const slots = new Set(this.unlocked.header.keyslots.map((s) => s.hint));
    return this.opened.db.select().from(users).orderBy(users.displayName).all().map((u) => ({
      username: u.username,
      displayName: u.displayName,
      role: u.role as Role,
      isActive: u.isActive,
      hasPassword: slots.has(u.passwordHash), // passwordHash column holds the slot hint
    }));
  }

  /** Adds a member or resets their password. Admins only, except a member setting their own password (same role). */
  async setMember(m: Member, password: string) {
    const username = m.username.trim();
    if (!username) throw new Error('Sign-in name is required');
    const own = !!this.user && username === this.user.username && m.role === this.user.role;
    if (!own) this.requireAdmin();
    if (password.length < 8) throw new Error('Password must be at least 8 characters');
    const header = await E.setUserPassword(this.unlocked, username, password);
    const hint = await E.usernameHint(this.churchId, username);
    const existing = this.opened.db.select().from(users).where(eq(users.username, username)).get();
    if (existing) {
      this.opened.db.update(users)
        .set({ displayName: m.displayName, role: m.role, isActive: true, passwordHash: hint, updatedAt: new Date().toISOString() })
        .where(eq(users.id, existing.id)).run();
    } else {
      this.opened.db.insert(users).values({ username, displayName: m.displayName || username, role: m.role, passwordHash: hint }).run();
    }
    this.unlocked = { ...this.unlocked, header };
    this.audit(existing ? 'reset_member_password' : 'add_member', `${username} (${m.role})`);
    this.ownSignInChange = own;
    try { await this.saveNow(); } finally { this.ownSignInChange = false; }
  }

  async updateMemberRole(username: string, role: Role, displayName?: string) {
    this.requireAdmin();
    this.opened.db.update(users)
      .set({ role, ...(displayName ? { displayName } : {}), updatedAt: new Date().toISOString() })
      .where(eq(users.username, username)).run();
    this.audit('change_member_role', `${username} → ${role}`);
    await this.saveNow();
  }

  async removeMember(username: string) {
    this.requireAdmin();
    if (username === this.user?.username) throw new Error("You can't remove yourself");
    this.unlocked = { ...this.unlocked, header: await E.removeUser(this.unlocked, username) };
    this.opened.db.update(users).set({ isActive: false, passwordHash: '' }).where(eq(users.username, username)).run();
    this.audit('remove_member', username);
    await this.saveNow();
  }

  /** After a recovery-key unlock: become (or create) an admin with a new password. */
  async claimAsAdmin(username: string, displayName: string, password: string) {
    const m: Member = { username: username.trim(), displayName: displayName.trim() || username.trim(), role: 'admin' };
    this.user = m;
    await this.takeLock().catch(() => {});
    if (this.lockedBy) throw new Error(`${this.lockedBy.owner} is editing right now. Try again in a few minutes.`);
    await this.setMember(m, password);
  }

  async changeOwnPassword(password: string) {
    if (!this.user) throw new Error('Not signed in');
    await this.setMember(this.user, password);
  }

  async rotateRecoveryKey(): Promise<string> {
    this.requireAdmin();
    const { header, recoveryKey } = await E.rotateRecoveryKey(this.unlocked);
    this.unlocked = { ...this.unlocked, header };
    this.audit('new_recovery_key');
    await this.saveNow();
    return recoveryKey;
  }

  // ---------- saving ----------
  onState(fn: (s: SaveState, err?: unknown) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private setState(s: SaveState, err?: unknown) {
    this.state = s;
    this.lastError = err ?? null;
    this.listeners.forEach((l) => l(s, err));
  }

  /** Called after each change; saves after a short delay. */
  markDirty() {
    this.dirty = true;
    this.setState('dirty');
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.saveNow().catch(() => {}), this.saveDelayMs);
  }

  get hasUnsavedChanges() { return this.dirty || this.state === 'saving'; }

  /** Saves now (waits for any in-flight save first). */
  async saveNow(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.saving) await this.saving.catch(() => {});
    if (this.lockedBy) throw new Error(`${this.lockedBy.owner} is editing; this window is read-only.`);
    if (this.user?.role === 'viewer' && !this.ownSignInChange) throw new Error('Viewers can’t save changes to the church file.');
    this.dirty = false;
    this.setState('saving');
    this.saving = (async () => {
      const plain = exportDatabase(this.opened); // throws on integrity failure / newer schema
      const file = await E.encryptFile(this.unlocked, plain);
      try {
        await this.adapter.save(file);
        await pendingStore.set(this.churchId, null);
      } catch (e) {
        if (e instanceof AuthExpiredError) await pendingStore.set(this.churchId, { file, savedAt: new Date().toISOString() });
        throw e;
      }
    })();
    try {
      await this.saving;
      this.setState(this.dirty ? 'dirty' : 'saved');
    } catch (e) {
      this.dirty = true;
      this.setState('error', e);
      throw e;
    } finally {
      this.saving = null;
    }
  }

  /** Decrypts a previous version for preview or restore. */
  async loadVersion(id: string): Promise<OpenedDb> {
    const file = await this.adapter.loadVersion(id);
    return openDatabase(await E.decryptFile(this.unlocked, file));
  }

  /** Replaces the current database with a previous version and saves it. */
  async restoreVersion(id: string) {
    this.requireAdmin();
    const prev = await this.loadVersion(id);
    this.opened.raw.close();
    this.opened = prev;
    this.audit('restore_version', id);
    await this.saveNow();
  }

  /**
   * The window is closing (not signing out). If everything is saved, let others edit right
   * away instead of waiting for the lock to expire. The lock stays set here: if the page comes
   * back from the browser's back/forward cache, the next heartbeat writes it again.
   */
  releaseLockOnExit() {
    // If this is a refresh, the reloaded page picks the lock back up (it may not get released below).
    if (this.lock) parkTabLockToken(this.lock.token);
    if (!this.lock || this.hasUnsavedChanges || !hasLockStore(this.adapter)) return;
    this.adapter.releaseLockOnExit?.();
  }

  /** Closes the session. The returned promise settles once the edit lock is released (best effort, never rejects). */
  close(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    if (this.heartbeat) clearInterval(this.heartbeat);
    // If releasing fails or is cut short, signing in again in this tab still reclaims the lock.
    if (this.lock) parkTabLockToken(this.lock.token);
    const released = this.lock && hasLockStore(this.adapter) ? releaseLock(this.adapter, this.lock).catch(() => {}) : Promise.resolve();
    this.lock = null;
    this.opened.raw.close();
    this.unlocked.dataKey.fill(0);
    return released;
  }
}
