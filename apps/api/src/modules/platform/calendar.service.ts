import { Injectable } from '@nestjs/common';
import { PrismaService, Tx } from '../../common/prisma.service';
import type { WorkingCalendar } from '@mahisys/domain';

const FALLBACK: WorkingCalendar = { shifts: [{ start: '00:00', end: '23:59' }], workingWeekdays: [0, 1, 2, 3, 4, 5, 6], holidays: [] };

/** Loads the plant working calendar used for SLA hours (SPEC §4.1). */
@Injectable()
export class CalendarService {
  constructor(private readonly prisma: PrismaService) {}

  async forPlant(plantId: string | null | undefined, tx?: Tx): Promise<{ cal: WorkingCalendar; shiftCodes: string[] }> {
    const db = tx ?? this.prisma;
    if (!plantId) return { cal: FALLBACK, shiftCodes: [] };
    const plant = await db.plant.findUnique({ where: { id: plantId } });
    if (!plant?.working_calendar_id) return { cal: FALLBACK, shiftCodes: [] };
    const c = await db.working_calendar.findUnique({ where: { id: plant.working_calendar_id } });
    if (!c) return { cal: FALLBACK, shiftCodes: [] };
    const shifts = (c.shifts as any[]) ?? [];
    return {
      cal: { shifts: shifts.map((s) => ({ start: s.start, end: s.end })), workingWeekdays: c.working_weekdays, holidays: c.holidays },
      shiftCodes: shifts.map((s) => s.code),
    };
  }

  /** Which shift code (if any) is running at `at` (IST). */
  async currentShift(plantId: string | null | undefined, at: Date, tx?: Tx): Promise<string | null> {
    const db = tx ?? this.prisma;
    if (!plantId) return null;
    const plant = await db.plant.findUnique({ where: { id: plantId } });
    if (!plant?.working_calendar_id) return null;
    const c = await db.working_calendar.findUnique({ where: { id: plant.working_calendar_id } });
    const ist = new Date(at.getTime() + 330 * 60000);
    const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
    for (const s of ((c?.shifts as any[]) ?? [])) {
      const [sh, sm] = s.start.split(':').map(Number);
      const [eh, em] = s.end.split(':').map(Number);
      const st = sh * 60 + sm;
      const en = eh * 60 + em;
      const inside = st <= en ? mins >= st && mins < en : mins >= st || mins < en;
      if (inside) return s.code;
    }
    return null;
  }
}
