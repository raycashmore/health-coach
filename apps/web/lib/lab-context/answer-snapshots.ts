import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { contextPacketSchema, snapshotSchema } from '@health-coach/health-core/lab-context';
import type { ContextPacket } from '@health-coach/health-core/lab-context';
import {
  contextAnswerLabelsSchema,
  contextAnswerReviewSchema,
  contextAnswerSnapshotSchema
} from '@health-coach/health-core/lab-context-answer';
import type { ContextAnswerReview, ContextAnswerSnapshot } from '@health-coach/health-core/lab-context-answer';

const sourceContextSchema = z.object({ activity: snapshotSchema.nullable(), asOf: z.iso.datetime({ offset: true }) });
export type AnswerSourceContext = z.infer<typeof sourceContextSchema>;

export const preparedAnswerSchema = z.object({
  packet: contextPacketSchema,
  prompt: z.string().min(1).max(12000),
  system: z.string().min(1).max(12000),
  version: z.literal('context-packet-answer-v1'),
  modelId: z.string().min(1).max(200),
  labels: contextAnswerLabelsSchema.nullable(),
  sourceContext: sourceContextSchema.optional()
});
export type PreparedAnswer = z.infer<typeof preparedAnswerSchema>;
export type PacketFreshness = (packet: ContextPacket, sourceContext?: AnswerSourceContext) => Promise<boolean>;
const uuidSchema = z.string().uuid();
const maxRecordBytes = 256 * 1024;
const runFile = promisify(execFile);

async function gitIgnored(directory: string) {
  try {
    await runFile('git', ['check-ignore', '--quiet', '--no-index', '--', path.join(directory, 'privacy-check.json')]);
    return true;
  } catch {
    return false;
  }
}

/** Local private replay storage. Callers must supply a dedicated, explicitly configured ignored directory. */
export function createAnswerSnapshotStore(
  directory: string,
  options: { isIgnored?: (directory: string) => Promise<boolean> } = {}
) {
  if (!path.isAbsolute(directory)) throw new Error('absolute-private-directory-required');
  const root = path.resolve(directory);
  const isIgnored = options.isIgnored ?? gitIgnored;
  async function verifyRoot() {
    // Check before creating anything, including directories.
    if (!(await isIgnored(root))) throw new Error('private-directory-must-be-ignored');
    await mkdir(root, { recursive: true, mode: 0o700 });
    if ((await realpath(root)) !== root || (await lstat(root)).isSymbolicLink())
      throw new Error('private-directory-symlink');
    if (((await lstat(root)).mode & 0o077) !== 0) throw new Error('private-directory-permissions');
  }
  function location(ownerId: string, id: string) {
    return path.join(root, uuidSchema.parse(ownerId), uuidSchema.parse(id));
  }
  async function verifyLocation(ownerId: string, id: string) {
    await verifyRoot();
    const locationPath = location(ownerId, id);
    if ((await realpath(locationPath)) !== locationPath) throw new Error('private-directory-symlink');
    return locationPath;
  }
  async function writeExclusive(filename: string, value: unknown) {
    const text = JSON.stringify(value);
    if (Buffer.byteLength(text, 'utf8') > maxRecordBytes) throw new Error('snapshot-too-large');
    const file = await open(filename, 'wx', 0o600);
    try {
      await file.writeFile(text);
      await file.sync();
    } finally {
      await file.close();
    }
  }
  async function readRecord(filename: string): Promise<unknown> {
    const metadata = await lstat(filename);
    if (
      !metadata.isFile() ||
      metadata.isSymbolicLink() ||
      metadata.size > maxRecordBytes ||
      (metadata.mode & 0o077) !== 0
    )
      throw new Error('invalid-private-snapshot');
    return JSON.parse(await readFile(filename, 'utf8'));
  }
  async function prepared(ownerId: string, id: string) {
    const locationPath = await verifyLocation(ownerId, id);
    return preparedAnswerSchema.parse(await readRecord(path.join(locationPath, 'input.json')));
  }
  function verifySnapshot(snapshot: ContextAnswerSnapshot, input: PreparedAnswer, id: string) {
    if (
      snapshot.id !== id ||
      snapshot.modelId !== input.modelId ||
      JSON.stringify(snapshot.packet) !== JSON.stringify(input.packet)
    )
      throw new Error('snapshot-input-mismatch');
    const ids = new Set([
      ...(input.packet.panel?.results.map((result) => result.evidenceId) ?? []),
      ...input.packet.windows.map((window) => window.id),
      ...input.packet.notes.sections.map((section) => section.evidenceId)
    ]);
    if (snapshot.answer.findings.some((finding) => finding.evidenceIds.some((evidenceId) => !ids.has(evidenceId))))
      throw new Error('invalid-citation');
  }
  async function fresh(input: PreparedAnswer, isCurrent: PacketFreshness) {
    if (!(await isCurrent(input.packet, input.sourceContext))) throw new Error('stale-context-packet');
  }
  return {
    async prepare(ownerId: string, raw: PreparedAnswer) {
      const input = preparedAnswerSchema.parse(raw);
      uuidSchema.parse(ownerId);
      await verifyRoot();
      const id = randomUUID();
      const ownerDirectory = path.join(root, ownerId);
      await mkdir(ownerDirectory, { mode: 0o700 }).catch((error: unknown) => {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
      });
      // Existing owner directories are allowed, but never symbolic links or broadly readable directories.
      if ((await realpath(ownerDirectory)) !== ownerDirectory || ((await lstat(ownerDirectory)).mode & 0o077) !== 0)
        throw new Error('invalid-owner-directory');
      const locationPath = location(ownerId, id);
      await mkdir(locationPath, { mode: 0o700 });
      await writeExclusive(path.join(locationPath, 'input.json'), input);
      return id;
    },
    async complete(ownerId: string, raw: ContextAnswerSnapshot, isCurrent: PacketFreshness) {
      const snapshot = contextAnswerSnapshotSchema.parse(raw);
      const input = await prepared(ownerId, snapshot.id);
      verifySnapshot(snapshot, input, snapshot.id);
      await fresh(input, isCurrent);
      await writeExclusive(path.join(location(ownerId, snapshot.id), 'result.json'), snapshot);
      return snapshot;
    },
    async read(ownerId: string, id: string, isCurrent: PacketFreshness) {
      const input = await prepared(ownerId, id);
      await fresh(input, isCurrent);
      const snapshot = contextAnswerSnapshotSchema.parse(
        await readRecord(path.join(location(ownerId, id), 'result.json'))
      );
      verifySnapshot(snapshot, input, id);
      await fresh(input, isCurrent);
      return { snapshot, input };
    },
    async latest(ownerId: string, isCurrent: PacketFreshness) {
      uuidSchema.parse(ownerId);
      await verifyRoot();
      const ownerDirectory = path.join(root, ownerId);
      let entries;
      try {
        entries = await readdir(ownerDirectory, { withFileTypes: true });
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
        throw error;
      }
      if ((await realpath(ownerDirectory)) !== ownerDirectory || ((await lstat(ownerDirectory)).mode & 0o077) !== 0)
        throw new Error('invalid-owner-directory');
      const completed: ContextAnswerSnapshot[] = [];
      for (const entry of entries) {
        uuidSchema.parse(entry.name);
        const locationPath = await verifyLocation(ownerId, entry.name);
        try {
          const snapshot = contextAnswerSnapshotSchema.parse(await readRecord(path.join(locationPath, 'result.json')));
          if (snapshot.id !== entry.name) throw new Error('snapshot-input-mismatch');
          completed.push(snapshot);
        } catch (error) {
          // A prepared run may have no result yet. All other corruption fails closed.
          if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
        }
      }
      completed.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id));
      const newest = completed[0];
      return newest ? this.read(ownerId, newest.id, isCurrent) : null;
    },
    async review(ownerId: string, id: string, raw: ContextAnswerReview, isCurrent: PacketFreshness) {
      const review = contextAnswerReviewSchema.parse(raw);
      const { input } = await this.read(ownerId, id, isCurrent);
      await fresh(input, isCurrent);
      // Reviews are separately append-only; ratings never overwrite the frozen generation inputs or output.
      const reviewId = randomUUID();
      await writeExclusive(path.join(location(ownerId, id), `review-${reviewId}.json`), {
        id: reviewId,
        snapshotId: id,
        createdAt: new Date().toISOString(),
        review
      });
      return { id: reviewId, review };
    }
  };
}
export type AnswerSnapshotStore = ReturnType<typeof createAnswerSnapshotStore>;
