type Edit<T> = { value: T; proposal?: string };

interface DraftState<T> {
  disk: T | undefined;
  diskSource?: 'read' | 'write';
  edit: Edit<T> | undefined;
  saving: boolean;
  conflict: boolean;
  error: string | null;
}

interface DraftIO<T, Version> {
  version(value: T): Version;
  read(watch: boolean): void;
  write(edit: Edit<T>, base: Version, id: number): void;
}

type DraftWriteResult<T> =
  | { status: 'saved' }
  | { status: 'conflict'; value: T }
  | { status: 'failed'; message: string; uncertain?: true };

let nextWrite = 0;

export class DocumentDraft<T, Version> {
  private state: DraftState<T> = {
    disk: undefined,
    edit: undefined,
    saving: false,
    conflict: false,
    error: null,
  };
  private base: T | undefined;
  private flight: { id: number; edit: Edit<T> } | undefined;
  private uncertain: Edit<T> | undefined;
  private queued = false;
  private retriedWithoutResult = false;
  private retryDelay = 2_000;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private scheduled: ReturnType<typeof setTimeout> | undefined;
  private timeout: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly io: DraftIO<T, Version>) {}

  snapshot = () => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private update(patch: Partial<DraftState<T>>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => {
      listener();
    });
  }

  private equal(a: T | undefined, b: T | undefined) {
    return a === undefined || b === undefined ? a === b : this.io.version(a) === this.io.version(b);
  }

  read = (watch = true) => this.io.read(watch);

  stage(value: T, proposal?: string, initial?: T) {
    if (!this.equal(this.state.edit?.value, value)) this.retriedWithoutResult = false;
    if (!this.state.edit) this.base = this.state.disk === undefined ? initial : this.state.disk;
    this.update({ edit: { value, proposal } });
  }

  schedule = (delay = 300) => {
    clearTimeout(this.scheduled);
    this.scheduled = setTimeout(this.flush, delay);
  };

  flushScheduled = () => {
    if (this.scheduled !== undefined) this.flush();
  };

  flush = () => {
    clearTimeout(this.scheduled);
    this.scheduled = undefined;
    this.queued = !!this.state.edit;
    if (this.uncertain) this.read(false);
    else this.send();
  };

  private send() {
    const { edit, disk, conflict } = this.state;
    if (!edit || !this.queued || this.flight || this.uncertain || conflict || disk === undefined)
      return;
    this.queued = false;
    const id = ++nextWrite;
    this.flight = { id, edit };
    this.update({ saving: true, error: null });
    this.timeout = setTimeout(
      () => this.fail('Waiting for the file to confirm the save.', true),
      5_000,
    );
    this.io.write(edit, this.io.version(this.base === undefined ? disk : this.base), id);
  }

  private clearFlight() {
    const previous = this.flight;
    this.flight = undefined;
    clearTimeout(this.timeout);
    return previous;
  }

  private poll() {
    clearTimeout(this.retry);
    if (!this.uncertain) return;
    this.retry = setTimeout(() => {
      this.retryDelay = Math.min(30_000, this.retryDelay * 2);
      this.poll();
      this.read(false);
    }, this.retryDelay);
  }

  fail(message: string, uncertain: boolean) {
    const sent = this.clearFlight();
    if (!sent) return;
    if (uncertain) {
      this.uncertain = sent.edit;
      this.poll();
    }
    this.update({ saving: false, error: message });
  }

  private saved(edit: Edit<T>, confirmedRead = false) {
    const current = this.state.edit;
    this.base = edit.value;
    if (this.state.conflict && !confirmedRead) this.update({ saving: false, error: null });
    else
      this.update({
        disk: edit.value,
        diskSource: 'write',
        edit: edit === current ? undefined : current,
        saving: false,
        conflict: false,
        error: null,
      });
    this.send();
  }

  acknowledge(value: T) {
    if (this.flight && this.equal(this.flight.edit.value, value)) {
      const sent = this.clearFlight();
      if (sent) this.saved(sent.edit);
    } else this.receive(value);
  }

  result(id: number, result: DraftWriteResult<T>) {
    if (this.flight?.id !== id) return;
    if (result.status === 'failed') {
      this.fail(result.message, result.uncertain === true);
      return;
    }
    if (result.status === 'conflict') {
      this.refuse(result.value);
      return;
    }
    const sent = this.clearFlight();
    if (sent) this.saved(sent.edit);
  }

  refuse(value: T) {
    const sent = this.clearFlight()?.edit ?? this.uncertain;
    this.uncertain = undefined;
    this.retryDelay = 2_000;
    clearTimeout(this.retry);
    const { edit } = this.state;
    if (!edit) {
      this.receive(value);
      return;
    }
    if (!edit.proposal && this.equal(edit.value, value)) return this.saved(edit, true);
    if (sent && !sent.proposal && this.equal(sent.value, value)) return this.saved(sent, true);
    this.update({ disk: value, diskSource: 'read', conflict: true, saving: false, error: null });
  }

  receive(value: T, hasSaveResults = true) {
    const { edit, disk, conflict } = this.state;
    if (!edit) {
      if (!this.equal(disk, value)) this.update({ disk: value, diskSource: 'read' });
      return;
    }
    const uncertain = this.uncertain;
    if (uncertain) {
      this.uncertain = undefined;
      this.retryDelay = 2_000;
      clearTimeout(this.retry);
      if (this.equal(uncertain.value, value)) {
        this.saved(uncertain, true);
        return;
      }
    }
    if (this.flight && this.equal(this.flight.edit.value, value)) {
      this.acknowledge(value);
      return;
    }
    if (!this.flight && !edit.proposal && this.equal(edit.value, value)) {
      this.saved(edit, true);
      return;
    }
    if (!this.equal(this.base, value) && this.base !== undefined) {
      this.update({ disk: value, diskSource: 'read', conflict: true, error: null });
      return;
    }
    this.base = value;
    if (!this.equal(disk, value) || (conflict && !edit.proposal)) {
      this.update({ disk: value, diskSource: 'read', conflict: conflict && !!edit.proposal });
    }
    // A legacy engine's refusal has no request id. Retrying once after a read
    // recovers an interruption without leaving a permanent refusal in a loop.
    if (uncertain && (hasSaveResults || !this.retriedWithoutResult)) {
      this.retriedWithoutResult = !hasSaveResults;
      this.queued = true;
    }
    this.send();
  }

  discard = () => {
    this.clearFlight();
    this.uncertain = undefined;
    this.retryDelay = 2_000;
    clearTimeout(this.retry);
    clearTimeout(this.scheduled);
    this.scheduled = undefined;
    this.queued = false;
    this.base = this.state.disk;
    this.update({ edit: undefined, saving: false, conflict: false, error: null });
  };

  keep = () => {
    if (!this.state.edit) return;
    this.base = this.state.disk;
    this.update({ edit: { value: this.state.edit.value }, conflict: false, error: null });
    this.flush();
  };
}
