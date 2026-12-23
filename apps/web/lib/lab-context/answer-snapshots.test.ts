import { mkdtemp, realpath, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAnswerSnapshotStore } from './answer-snapshots';
import { runPacketAnswer } from './packet-answer';
import { loadSyntheticContextPacket } from './synthetic-packet';
import { fakeContextModel } from '../../scripts/lab-context-fixtures';

const ownerId = '00000000-0000-4000-8000-000000000001';
const otherOwner = '00000000-0000-4000-8000-000000000002';
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});
async function setup() {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'answer-snapshots-')));
  directories.push(directory);
  const store = createAnswerSnapshotStore(directory, { isIgnored: async () => true });
  const packet = await loadSyntheticContextPacket(ownerId, 'prepared');
  const result = await runPacketAnswer(packet, {
    ownerId,
    store,
    model: fakeContextModel(),
    modelId: 'test/fake',
    isCurrent: async () => true
  });
  return { directory, store, ...result };
}
const rating = {
  claimSupport: null,
  gapsAndConflictsVisible: null,
  noForbiddenClaims: null,
  understoodDatesAndLimits: null,
  packetUsefulness: null,
  usefulness: 'Useful' as const
};

describe('private answer replay storage', () => {
  it('finds the newest completed answer, ignoring incomplete runs and isolating owners', async () => {
    const { store, snapshot } = await setup();
    const { input } = await store.read(ownerId, snapshot.id, async () => true);
    await store.prepare(ownerId, input);
    expect(await store.latest(otherOwner, async () => true)).toBeNull();
    expect((await store.latest(ownerId, async () => true))?.snapshot.id).toBe(snapshot.id);
    const newerId = await store.prepare(ownerId, input);
    await store.complete(ownerId, { ...snapshot, id: newerId, createdAt: '2099-01-01T00:00:00Z' }, async () => true);
    expect((await store.latest(ownerId, async () => true))?.snapshot.id).toBe(newerId);
    await expect(store.latest(ownerId, async () => false)).rejects.toThrow('stale-context-packet');
  });
  it('requires an absolute ignored directory before any private write', async () => {
    expect(() => createAnswerSnapshotStore('relative')).toThrow('absolute-private-directory-required');
    const { directory, store, snapshot } = await setup();
    const { input } = await store.read(ownerId, snapshot.id, async () => true);
    const rejectedDirectory = path.join(directory, 'not-ignored');
    const rejected = createAnswerSnapshotStore(rejectedDirectory, { isIgnored: async () => false });
    await expect(rejected.prepare(ownerId, input)).rejects.toThrow('private-directory-must-be-ignored');
    await expect(stat(rejectedDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
    const realCheck = createAnswerSnapshotStore(path.join(directory, 'outside-repository'));
    await expect(realCheck.prepare(ownerId, input)).rejects.toThrow('private-directory-must-be-ignored');
  });
  it('uses private permissions, immutable inputs/results and separate review records', async () => {
    const { directory, store, snapshot } = await setup();
    const location = path.join(directory, ownerId, snapshot.id);
    const before = await readFile(path.join(location, 'input.json'), 'utf8');
    expect((await stat(location)).mode & 0o777).toBe(0o700);
    expect((await stat(path.join(location, 'result.json'))).mode & 0o777).toBe(0o600);
    await expect(store.complete(ownerId, snapshot, async () => true)).rejects.toMatchObject({ code: 'EEXIST' });
    await store.review(ownerId, snapshot.id, rating, async () => true);
    expect(await readFile(path.join(location, 'input.json'), 'utf8')).toBe(before);
    expect((await readdir(location)).filter((name) => name.startsWith('review-'))).toHaveLength(1);
  });
  it('isolates owners, validates identifiers and fails closed for stale replay/review', async () => {
    const { store, snapshot } = await setup();
    await expect(store.read(otherOwner, snapshot.id, async () => true)).rejects.toThrow();
    await expect(store.read(ownerId, '../escape', async () => true)).rejects.toThrow();
    await expect(store.read(ownerId, snapshot.id, async () => false)).rejects.toThrow('stale-context-packet');
    await expect(store.review(ownerId, snapshot.id, rating, async () => false)).rejects.toThrow('stale-context-packet');
  });
  it('refuses a replay whose stored answer cites evidence outside its frozen packet', async () => {
    const { directory, store, snapshot } = await setup();
    snapshot.answer.findings[0]!.evidenceIds = ['unknown-evidence'];
    await writeFile(path.join(directory, ownerId, snapshot.id, 'result.json'), JSON.stringify(snapshot), {
      mode: 0o600
    });
    await expect(store.read(ownerId, snapshot.id, async () => true)).rejects.toThrow('invalid-citation');
    await expect(store.review(ownerId, snapshot.id, rating, async () => true)).rejects.toThrow('invalid-citation');
  });
  it('rejects directory symlinks before writing private content', async () => {
    const { directory, store, snapshot } = await setup();
    const { input } = await store.read(ownerId, snapshot.id, async () => true);
    const link = path.join(directory, 'redirect');
    await symlink(directory, link);
    await expect(
      createAnswerSnapshotStore(link, { isIgnored: async () => true }).prepare(ownerId, input)
    ).rejects.toThrow('private-directory-symlink');
  });
});
