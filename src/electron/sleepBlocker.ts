import type { PowerSaveBlocker } from 'electron';

/** Holds the computer awake for the host; the screen can still turn off. At most one hold exists. */
export class SleepBlocker {
  private hold: number | undefined;

  constructor(private readonly blocker: Pick<PowerSaveBlocker, 'start' | 'stop'>) {}

  set(on: boolean): void {
    if (on === (this.hold !== undefined)) return;
    if (this.hold === undefined) {
      this.hold = this.blocker.start('prevent-app-suspension');
    } else {
      this.blocker.stop(this.hold);
      this.hold = undefined;
    }
  }
}
