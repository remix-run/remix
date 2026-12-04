let bunHmrParentProcess = false

export function hasBunHmrParentProcess(): boolean {
  return bunHmrParentProcess
}

export function markBunHmrParentProcess(): void {
  bunHmrParentProcess = true
}
