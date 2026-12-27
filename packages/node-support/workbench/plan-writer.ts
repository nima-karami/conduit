import { placeOf } from '@conduit/workspace/place';
import { contentHash } from '@conduit/workspace/review-marks';
import { planPath, planWriteRefusal, readPlanMarkdownSync, writePlanFile } from './conduit-fs';

/**
 * The host half of the plan editor's write-through. An agent may have rewritten the file since the
 * edit began, and the watcher needs its own settle time to say so, so the check has to be against
 * the disk at write time. `writeAtomic` offers no compare-and-swap and an agent takes no lock of
 * ours: a write landing between this read and the rename is still lost.
 */

export type PlanWriteResult =
  | { kind: 'written' }
  /** Nothing was written: the disk holds a version the edit was not based on. */
  | { kind: 'stale'; markdown: string | null };

type RecordFingerprint = (root: string, slug: string, fingerprint: string) => void;

export class PlanWriter {
  /** The compare and its write are one step per plan, or a queued save would compare against a
   *  file its predecessor is about to replace. */
  private readonly tails = new Map<string, Promise<unknown>>();

  /** `record` hears what the file is about to hold, or what a refusal is about to show. */
  constructor(private readonly record: RecordFingerprint) {}

  async write(
    root: string,
    slug: string,
    base: string | null,
    markdown: string,
    canWrite: () => boolean = () => true,
  ): Promise<PlanWriteResult> {
    const refusal = planWriteRefusal(slug, markdown);
    if (refusal) throw new Error(refusal);
    const file = planPath(root, slug);
    const key = placeOf(file) ?? file;
    const run = async () => {
      if (!canWrite()) throw Error('Plan access changed.');
      return this.compareThenWrite(root, slug, base, markdown);
    };
    const previous = this.tails.get(key);
    const result = previous ? previous.then(run, run) : run();
    this.tails.set(key, result);
    const clear = () => {
      if (this.tails.get(key) === result) this.tails.delete(key);
    };
    void result.then(clear, clear);
    return result;
  }

  private async compareThenWrite(
    root: string,
    slug: string,
    base: string | null,
    markdown: string,
  ): Promise<PlanWriteResult> {
    const disk = this.readDisk(root, slug);
    // An absent file and an empty one are the same version to the plan store's conflict.
    if ((disk ?? '') !== (base ?? '') && disk !== markdown) {
      this.record(root, slug, contentHash(disk ?? ''));
      return { kind: 'stale', markdown: disk ?? null };
    }
    // Recorded BEFORE the write, unlike the notes path: the fs event can land before the promise
    // settles, and an unrecorded write comes back to the editor as an external edit mid-keystroke.
    this.record(root, slug, contentHash(markdown));
    await writePlanFile(root, slug, markdown);
    return { kind: 'written' };
  }

  private readDisk(root: string, slug: string): string | undefined {
    try {
      return readPlanMarkdownSync(root, slug);
    } catch (cause) {
      // The errno stays out of the text: the renderer reads EACCES/EPERM there as "this file is
      // read-only", and a momentary lock on reading it is not that.
      throw new Error("couldn't read the plan file to check it for changes", { cause });
    }
  }
}
