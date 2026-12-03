import { Injectable } from '@nestjs/common';

/** Injectable clock so tests can drive SLA timers with a fake time (SPEC §17.1). */
@Injectable()
export class Clock {
  private fixed: Date | null = null;
  now(): Date {
    return this.fixed ? new Date(this.fixed) : new Date();
  }
  /** The fixed time when one is set (tests, simulations), else null. */
  fixedNow(): Date | null {
    return this.fixed ? new Date(this.fixed) : null;
  }
  set(d: Date | string) {
    this.fixed = new Date(d);
  }
  advanceMinutes(m: number) {
    this.fixed = new Date(this.now().getTime() + m * 60000);
  }
  reset() {
    this.fixed = null;
  }
}
