type Conflict =
  | { kind: 'stale'; current: string | null; onApplyMine(): void; onUseTheirs(): void }
  | { kind: 'unsaved'; message: string; onTryAgain(): void };

export function ConflictLine({ machine, state }: { machine: string; state: Conflict }) {
  return (
    <div className="settings-conflict">
      <span role="status">
        {state.kind === 'stale'
          ? `Changed on ${machine}${state.current === null ? '' : `: ${state.current}`}`
          : `Not saved. ${state.message}`}
      </span>
      {state.kind === 'stale' ? (
        <>
          <button type="button" className="btn btn--sm" onClick={state.onApplyMine}>
            Apply mine
          </button>
          <button type="button" className="btn btn--sm" onClick={state.onUseTheirs}>
            Use {machine}’s
          </button>
        </>
      ) : (
        <button type="button" className="btn btn--sm" onClick={state.onTryAgain}>
          Try again
        </button>
      )}
    </div>
  );
}
