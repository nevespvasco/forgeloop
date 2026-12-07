/**
 * The "pause autonomy" switch (ADR-0052). While it is on, the policy decides nothing by itself: every question goes to
 * a person, or is refused when nobody is there. One per app; runs read it each time they ask, so it takes effect
 * mid-run without restarting anything.
 */
export class KillSwitch {
  private on = false
  private readonly listeners = new Set<(paused: boolean) => void>()

  get paused(): boolean {
    return this.on
  }

  set(paused: boolean): void {
    if (this.on === paused) return
    this.on = paused
    for (const l of this.listeners) l(paused)
  }

  onChange(listener: (paused: boolean) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}
