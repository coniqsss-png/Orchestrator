export interface MutableRefLike<T> {
  current: T;
}

/**
 * Synchronous single-flight lock for React event handlers (prevents double-click
 * or rapid key-repeat re-entrancy before React commits updated disabled state).
 */
export function tryBeginSingleFlight(busyRef: MutableRefLike<boolean>): boolean {
  if (busyRef.current) return false;
  busyRef.current = true;
  return true;
}

/**
 * Starts a sequence-tagged single-flight async operation.
 * Returns null if an operation is already in flight; otherwise returns the
 * monotonic sequence token used to suppress stale async completions.
 */
export function beginSingleFlightSeq(
  busyRef: MutableRefLike<boolean>,
  seqRef: MutableRefLike<number>,
): number | null {
  if (busyRef.current) return null;
  busyRef.current = true;
  seqRef.current += 1;
  return seqRef.current;
}

/**
 * Invalidates any in-flight sequence-tagged operation (e.g. on workspace/checkpoint
 * switch or unmount) and releases the single-flight lock for the next target.
 */
export function invalidateSingleFlightSeq(
  busyRef: MutableRefLike<boolean>,
  seqRef: MutableRefLike<number>,
): void {
  seqRef.current += 1;
  busyRef.current = false;
}

/**
 * Completes a sequence-tagged operation only if its token is still current.
 * Returns true if this caller owned the active token and released the lock.
 */
export function finishSingleFlightSeq(
  busyRef: MutableRefLike<boolean>,
  seqRef: MutableRefLike<number>,
  seq: number,
): boolean {
  if (seqRef.current !== seq) return false;
  busyRef.current = false;
  return true;
}
