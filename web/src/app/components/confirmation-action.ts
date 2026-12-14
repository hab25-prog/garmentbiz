export interface ConfirmationLock {
  current: boolean;
}

export async function runConfirmationAction(
  lock: ConfirmationLock,
  action: () => void | Promise<void>,
): Promise<boolean> {
  if (lock.current) return false;
  lock.current = true;
  try {
    await action();
    return true;
  } catch {
    return false;
  } finally {
    lock.current = false;
  }
}
