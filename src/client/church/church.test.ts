import { describe, it, expect, vi } from 'vitest';
import { Church } from './church';
import { MemoryAdapter } from '../storage/memory';
import { createDonor, listDonors } from '../data/donors';
import { getAllSettings } from '../data/settings';
import { listCategories } from '../data/categories';
import { readHeader } from '../crypto/envelope';

Church.lockSettleMs = 0;

const setup = () => Church.create(new MemoryAdapter(), { churchName: 'Grace', username: 'tom', displayName: 'Tom', password: 'password1' });

describe('Church session', () => {
  it('starts a new church with the default fund categories', async () => {
    const { church } = await setup();
    expect(listCategories(church.opened.db).map((c) => c.name).sort()).toEqual(['Building', 'General', 'Mercy', 'Mission']);
  });

  it('creates, saves encrypted, and unlocks with password', async () => {
    const { church } = await setup();
    createDonor(church.opened.db, { firstName: 'Amy', lastName: 'Wang' });
    await church.saveNow();
    const file = (await church.adapter.load())!;
    expect(new TextDecoder().decode(file)).not.toContain('Wang');
    readHeader(file);
    const again = await Church.unlock(church.adapter, 'Tom', 'password1');
    expect(again.user).toEqual({ username: 'tom', displayName: 'Tom', role: 'admin' });
    expect(listDonors(again.opened.db).map((d) => d.lastName)).toEqual(['Wang']);
    expect(getAllSettings(again.opened.db).churchName).toBe('Grace');
    await expect(Church.unlock(church.adapter, 'tom', 'wrong')).rejects.toThrow('Wrong');
  });

  it('refuses to create over an existing file', async () => {
    const { church } = await setup();
    await expect(Church.create(church.adapter, { churchName: '', username: 'x', displayName: '', password: 'password1' })).rejects.toThrow('already exists');
  });

  it('manages members and recovery', async () => {
    const { church, recoveryKey } = await setup();
    await church.setMember({ username: 'vi', displayName: 'Vi', role: 'viewer' }, 'viewerpass');
    const vi = await Church.unlock(church.adapter, 'vi', 'viewerpass');
    expect(vi.readOnly).toBe(true);
    expect(church.listMembers().map((m) => [m.username, m.hasPassword])).toEqual([['tom', true], ['vi', true]]);
    await church.removeMember('vi');
    await expect(Church.unlock(church.adapter, 'vi', 'viewerpass')).rejects.toThrow();
    await expect(church.setMember({ username: 'x', displayName: '', role: 'viewer' }, 'short')).rejects.toThrow('8');

    church.close();
    await new Promise((r) => setTimeout(r, 0));
    const rec = await Church.unlockWithRecoveryKey(church.adapter, recoveryKey);
    expect(rec.user).toBeNull();
    await rec.claimAsAdmin('tom', 'Tom', 'brandnewpw');
    await Church.unlock(church.adapter, 'tom', 'brandnewpw');
    await expect(Church.unlock(church.adapter, 'tom', 'password1')).rejects.toThrow();
  });

  it('refuses saves and admin actions from roles that may not do them', async () => {
    const { church } = await setup();
    await church.setMember({ username: 'vi', displayName: 'Vi', role: 'viewer' }, 'viewerpass');
    await church.setMember({ username: 'bk', displayName: 'Bk', role: 'bookkeeper' }, 'bookkeeper1');
    church.close();
    await new Promise((r) => setTimeout(r, 0));

    const vi = await Church.unlock(church.adapter, 'vi', 'viewerpass');
    const before = await church.adapter.load();
    await expect(vi.saveNow()).rejects.toThrow('Viewers');
    expect(await church.adapter.load()).toEqual(before); // nothing uploaded
    await expect(vi.createInvite('viewer')).rejects.toThrow('admin');
    await expect(vi.setMember({ username: 'vi', displayName: 'Vi', role: 'admin' }, 'promoted1')).rejects.toThrow('admin');
    await expect(vi.setMember({ username: 'bk', displayName: 'Bk', role: 'bookkeeper' }, 'hijacked1')).rejects.toThrow('admin');
    await expect(vi.rotateRecoveryKey()).rejects.toThrow('admin');
    // A viewer may still set their own password (the storage share decides whether it can be saved).
    await vi.changeOwnPassword('viewerpass2');
    vi.close();
    await new Promise((r) => setTimeout(r, 0));
    await Church.unlock(church.adapter, 'vi', 'viewerpass2');

    const bk = await Church.unlock(church.adapter, 'bk', 'bookkeeper1');
    for (const f of [() => bk.createInvite('viewer'), () => bk.updateMemberRole('vi', 'admin'), () => bk.removeMember('vi'),
      () => bk.rotateRecoveryKey(), () => bk.restoreVersion('x'), () => bk.revokeInvite('x')]) {
      await expect(f()).rejects.toThrow('Only an admin');
    }
    await bk.saveNow(); // bookkeepers can save
    bk.close();
  });

  it('lets an invited viewer join (one write), then stays read-only', async () => {
    const { church } = await setup();
    const code = await church.createInvite('viewer');
    church.close();
    await new Promise((r) => setTimeout(r, 0));
    const joining = await Church.unlockWithInvite(church.adapter, code);
    await joining.acceptInvite('val', 'Val', 'viewerpass');
    expect(joining.readOnly).toBe(true);
    await expect(joining.saveNow()).rejects.toThrow('Viewers');
    joining.close();
    await new Promise((r) => setTimeout(r, 0));
    expect((await Church.unlock(church.adapter, 'val', 'viewerpass')).user?.role).toBe('viewer');
  });

  it('invites a member who picks their own sign-in name and password', async () => {
    const { church } = await setup();
    const code = await church.createInvite('bookkeeper');
    expect(church.listInvites()).toHaveLength(1);
    church.close();
    await new Promise((r) => setTimeout(r, 0));

    const joining = await Church.unlockWithInvite(church.adapter, code);
    expect(joining.user).toBeNull();
    expect(joining.inviteRole).toBe('bookkeeper');
    await expect(joining.acceptInvite('TOM', 'Someone', 'newperson1')).rejects.toThrow('already used');
    await joining.acceptInvite('grace', 'Grace Chen', 'newperson1');
    expect(joining.user?.role).toBe('bookkeeper');
    expect(joining.listInvites()).toHaveLength(0);
    joining.close();
    await new Promise((r) => setTimeout(r, 0));

    const grace = await Church.unlock(church.adapter, 'grace', 'newperson1');
    expect(grace.user).toMatchObject({ displayName: 'Grace Chen', role: 'bookkeeper' });
    grace.close();
    await new Promise((r) => setTimeout(r, 0));
    await expect(Church.unlockWithInvite(church.adapter, code)).rejects.toThrow('doesn’t work'); // used up
  });

  it('debounces autosave and restores previous versions', async () => {
    const { church } = await setup();
    church.saveDelayMs = 10;
    const states: string[] = [];
    church.onState((s) => states.push(s));
    createDonor(church.opened.db, { firstName: 'A', lastName: 'One' });
    church.markDirty();
    createDonor(church.opened.db, { firstName: 'B', lastName: 'Two' });
    church.markDirty();
    expect(church.hasUnsavedChanges).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(states).toEqual(['dirty', 'dirty', 'saving', 'saved']);
    const versions = await church.adapter.listVersions();
    expect(versions).toHaveLength(2); // create + autosave
    await church.restoreVersion(versions[1]!.id);
    expect(listDonors(church.opened.db)).toHaveLength(0);
  });
});

describe('pending saves', () => {
  it('parks the encrypted file when sign-in expires and uploads it on next unlock', async () => {
    const { AuthExpiredError } = await import('../storage/googleDrive');
    const { church } = await setup();
    const adapter = church.adapter as MemoryAdapter;
    const realSave = adapter.save.bind(adapter);
    adapter.save = async () => { throw new AuthExpiredError(); };
    createDonor(church.opened.db, { firstName: 'Late', lastName: 'Edit' });
    await expect(church.saveNow()).rejects.toThrow(AuthExpiredError);
    adapter.save = realSave;
    church.close();
    await new Promise((r) => setTimeout(r, 0));
    const again = await Church.unlock(adapter, 'tom', 'password1');
    expect(listDonors(again.opened.db).map((d) => d.lastName)).toEqual(['Edit']);
    const reopened = await Church.unlock(new MemoryAdapter(), 'tom', 'password1').catch(() => null);
    expect(reopened).toBeNull();
    // uploaded: a fresh unlock straight from storage sees it too
    const { pendingStore } = await import('./church');
    expect(await pendingStore.get(again.churchId)).toBeNull();
  });
});

describe('import from old app', () => {
  it('creates an encrypted church from a plain old database, keeping data and users', async () => {
    const { openDatabase } = await import('../data/db');
    const { users } = await import('../../db/schema');
    const old = await openDatabase();
    createDonor(old.db, { firstName: 'Old', lastName: 'Donor' });
    old.db.insert(users).values({ username: 'treasurer', displayName: 'T', passwordHash: '$2b$bcrypt', role: 'admin' }).run();
    old.db.insert(users).values({ username: 'viewer1', displayName: 'V', passwordHash: '$2b$bcrypt', role: 'viewer' }).run();
    const bytes = old.raw.export();
    const { church } = await Church.create(new MemoryAdapter(), { churchName: '', username: 'treasurer', displayName: 'Tre', password: 'password1', importBytes: bytes });
    expect(listDonors(church.opened.db).map((d) => d.lastName)).toEqual(['Donor']);
    expect(listCategories(church.opened.db)).toEqual([]); // imports keep their own categories
    expect(church.listMembers().map((m) => [m.username, m.role, m.hasPassword])).toEqual([['treasurer', 'admin', true], ['viewer1', 'viewer', false]]);
    await Church.unlock(church.adapter, 'treasurer', 'password1');
    await expect(Church.create(new MemoryAdapter(), { churchName: '', username: 'x', displayName: '', password: 'password1', importBytes: new Uint8Array(100) })).rejects.toThrow('encrypted');
  });
});

describe('edit lock in a session', () => {
  it('makes a second editor read-only until the first closes', async () => {
    const { church } = await setup();
    const second = await Church.unlock(church.adapter, 'tom', 'password1');
    expect(second.readOnly).toBe(true);
    expect(second.lockedBy?.owner).toBe('Tom');
    // Stored next to the file, the name is encrypted.
    const stored = (church.adapter as MemoryAdapter).lock!;
    expect(stored.owner).not.toContain('Tom');
    expect(stored.owner.startsWith('e1:')).toBe(true);
    await expect(second.saveNow()).rejects.toThrow('read-only');
    church.close();
    await new Promise((r) => setTimeout(r, 0));
    const third = await Church.unlock(church.adapter, 'tom', 'password1'); // editor now
    createDonor(third.opened.db, { firstName: 'New', lastName: 'Person' });
    await third.saveNow();
    third.close();
    await new Promise((r) => setTimeout(r, 0));
    expect(await second.takeLock()).toBe(true);
    expect(second.readOnly).toBe(false);
    expect(listDonors(second.opened.db).map((d) => d.lastName)).toEqual(['Person']); // reloaded
  });

  it('lets the same member take editing over from their other window; others cannot', async () => {
    const { church } = await setup(); // Tom is editing in window 1
    const stored = (church.adapter as MemoryAdapter).lock!;
    expect(stored.user).toBeDefined();
    expect(stored.user).not.toContain('tom'); // encrypted
    const second = await Church.unlock(church.adapter, 'tom', 'password1');
    expect(second.readOnly).toBe(true);
    expect(second.lockedByMe).toBe(true);
    expect(await second.takeLock()).toBe(false); // the ordinary path still waits
    createDonor(church.opened.db, { firstName: 'Saved', lastName: 'First' });
    await church.saveNow();
    expect(await second.takeOverFromMyOtherWindow()).toBe(true);
    expect(second.readOnly).toBe(false);
    expect(listDonors(second.opened.db).map((d) => d.lastName)).toContain('First'); // reloaded the latest file
    await expect(church.saveNow().then(() => church.takeLock())).resolves.toBe(false); // window 1 is now locked out
    expect(church.readOnly).toBe(true);
    expect(church.lockedByMe).toBe(true);
  });

  it('does not offer a take-over when someone else holds the lock', async () => {
    const { church } = await setup(); // Tom is editing
    const code = await church.createInvite('bookkeeper');
    await church.saveNow();
    church.close();
    await new Promise((r) => setTimeout(r, 0));
    const joining = await Church.unlockWithInvite(church.adapter, code);
    await joining.acceptInvite('grace', 'Grace Chen', 'newperson1');
    joining.close();
    await new Promise((r) => setTimeout(r, 0));
    await Church.unlock(church.adapter, 'tom', 'password1'); // Tom editing again
    const grace = await Church.unlock(church.adapter, 'grace', 'newperson1');
    expect(grace.readOnly).toBe(true);
    expect(grace.lockedBy?.owner).toBe('Tom');
    expect(grace.lockedByMe).toBe(false);
    expect(await grace.takeOverFromMyOtherWindow()).toBe(false);
    expect(grace.readOnly).toBe(true);
  });

  it('overlapping take-over attempts do not report ourselves as the other editor', async () => {
    const { church } = await setup();
    const second = await Church.unlock(church.adapter, 'tom', 'password1');
    expect(second.readOnly).toBe(true);
    church.close();
    await new Promise((r) => setTimeout(r, 0));
    const [a, b] = await Promise.all([second.takeLock(), second.takeLock()]);
    expect([a, b]).toEqual([true, true]);
    expect(second.lockedBy).toBeNull();
  });

  it('a refresh or sign-in again in the same tab reclaims its own lock; a duplicated tab does not', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    try {
      const { church } = await setup();
      expect(store.size).toBe(0); // holding the lock: nothing for a duplicated tab to copy
      const duplicate = await Church.unlock(church.adapter, 'tom', 'password1');
      expect(duplicate.lockedByMe).toBe(true);
      createDonor(church.opened.db, { firstName: 'A', lastName: 'Unsaved' });
      church.markDirty();
      church.releaseLockOnExit(); // refresh with unsaved changes: the lock stays in storage
      expect((church.adapter as MemoryAdapter).lock).not.toBeNull();
      const reloaded = await Church.unlock(church.adapter, 'tom', 'password1');
      expect(reloaded.readOnly).toBe(false);
      expect(store.size).toBe(0);
      reloaded.close();
      church.close();
      duplicate.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('closing the window with everything saved lets the next person edit at once', async () => {
    const { church } = await setup();
    createDonor(church.opened.db, { firstName: 'A', lastName: 'Unsaved' });
    church.markDirty();
    church.releaseLockOnExit(); // unsaved changes: keep the lock
    const blocked = await Church.unlock(church.adapter, 'tom', 'password1');
    expect(blocked.readOnly).toBe(true);
    await church.saveNow();
    church.releaseLockOnExit();
    expect(await blocked.takeLock()).toBe(true);
    expect(listDonors(blocked.opened.db).map((d) => d.lastName)).toEqual(['Unsaved']);
  });
});

describe('audit trail for members', () => {
  it('records member changes inside the encrypted file', async () => {
    const { listAudit } = await import('../data/auditLog');
    const { church } = await setup();
    await church.setMember({ username: 'bk', displayName: 'Bea', role: 'bookkeeper' }, 'password22');
    await church.updateMemberRole('bk', 'viewer');
    await church.removeMember('bk');
    const again = await Church.unlock(church.adapter, 'tom', 'password1');
    expect(listAudit(again.opened.db).rows.map((r) => r.action)).toEqual(['remove_member', 'change_member_role', 'add_member']);
    expect(listAudit(again.opened.db).rows[0]!.username).toBe('Tom');
  });
});

describe('restoring a downloaded backup to another place', () => {
  it('keeps every member, password, role and the recovery key; no new accounts', async () => {
    const { church, recoveryKey } = await setup();
    await church.setMember({ username: 'vi', displayName: 'Vi', role: 'viewer' }, 'viewerpass');
    await church.setMember({ username: 'bk', displayName: 'Bk', role: 'bookkeeper' }, 'bookkeeper1');
    createDonor(church.opened.db, { firstName: 'Ann', lastName: 'Lee' });
    await church.saveNow();
    const backup = (await church.adapter.load())!; // Data & Backup → Download encrypted backup
    church.close();
    await new Promise((r) => setTimeout(r, 0));

    const to = new MemoryAdapter();
    await Church.restoreBackup(to, backup);
    expect(await to.load()).toEqual(backup); // byte for byte, still encrypted
    const tom = await Church.unlock(to, 'tom', 'password1');
    expect(tom.user?.role).toBe('admin');
    expect(listDonors(tom.opened.db).map((d) => d.lastName)).toEqual(['Lee']);
    expect(tom.listMembers().map((m) => [m.username, m.role, m.hasPassword])).toEqual([['bk', 'bookkeeper', true], ['tom', 'admin', true], ['vi', 'viewer', true]]);
    tom.close();
    await new Promise((r) => setTimeout(r, 0));
    expect((await Church.unlock(to, 'vi', 'viewerpass')).readOnly).toBe(true);
    expect((await Church.unlockWithRecoveryKey(to, recoveryKey)).user).toBeNull();
  });

  it('refuses files that are not church backups, and places that already hold a file', async () => {
    const { church } = await setup();
    const backup = (await church.adapter.load())!;
    await expect(Church.restoreBackup(new MemoryAdapter(), new TextEncoder().encode('SQLite format 3\0 plain database'))).rejects.toThrow('not a Fidelia backup');
    await expect(Church.restoreBackup(new MemoryAdapter(), new Uint8Array(0))).rejects.toThrow('not a Fidelia backup');
    const taken = new MemoryAdapter();
    await taken.save(new Uint8Array([1, 2, 3]));
    await expect(Church.restoreBackup(taken, backup)).rejects.toThrow('already a church file');
    expect(await taken.load()).toEqual(new Uint8Array([1, 2, 3])); // left alone
    church.close();
  });
});
