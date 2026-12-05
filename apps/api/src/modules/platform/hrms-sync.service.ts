import { Inject, Injectable } from '@nestjs/common';
import { HrmsAdapter } from '@mahisys/integrations';
import { PrismaService } from '../../common/prisma.service';
import { AuditService } from './audit.service';

export const HRMS_ADAPTER = 'HRMS_ADAPTER';

/**
 * MahiSys HRMS integration (SPEC §8.13): employees and the shift roster flow in through the
 * adapter; the ERP uses them for task ownership and labour cost. Without HRMS the built-in
 * employee_ref / roster tables are maintained directly.
 * Matching: employee by code; roster rows by (plant code, role, shift, date) replace that day's rows
 * for the same role/plant/shift. Employees are linked to users by mobile number.
 */
@Injectable()
export class HrmsSyncService {
  constructor(private readonly prisma: PrismaService, @Inject(HRMS_ADAPTER) private readonly hrms: HrmsAdapter, private readonly audit: AuditService) {}

  async sync(companyId: string, date: string) {
    const employees = await this.hrms.listEmployees();
    let upserted = 0;
    for (const e of employees) {
      const user = e.mobile ? await this.prisma.user.findFirst({ where: { company_id: companyId, mobile: e.mobile } }) : null;
      await this.prisma.employee_ref.upsert({
        where: { company_id_code: { company_id: companyId, code: e.code } },
        create: { company_id: companyId, code: e.code, name: e.name, skills: e.skills, hourly_cost_paise: e.hourlyCostPaise, user_id: user?.id ?? null, hrms_ref: e.code },
        update: { name: e.name, skills: e.skills, hourly_cost_paise: e.hourlyCostPaise, user_id: user?.id ?? null },
      });
      upserted++;
    }
    const roster = await this.hrms.roster(date);
    const plants = await this.prisma.plant.findMany({ where: { company_id: companyId } });
    const day = new Date(`${date}T00:00:00Z`);
    let rostered = 0;
    const skipped: string[] = [];
    await this.prisma.tx(async (tx) => {
      for (const r of roster) {
        const plant = plants.find((p) => p.code === r.plantCode);
        const emp = await tx.employee_ref.findUnique({ where: { company_id_code: { company_id: companyId, code: r.employeeCode } } });
        if (!plant || !emp?.user_id) { skipped.push(`${r.employeeCode}@${r.plantCode}`); continue; }
        await tx.roster.deleteMany({ where: { company_id: companyId, plant_id: plant.id, role_code: r.roleCode, shift_code: r.shiftCode, valid_from: day, valid_to: day } });
        await tx.roster.create({ data: { company_id: companyId, plant_id: plant.id, role_code: r.roleCode, shift_code: r.shiftCode, user_id: emp.user_id, valid_from: day, valid_to: day } });
        rostered++;
      }
      await this.audit.record(tx, 'hrms_sync', date, 'sync', undefined, { employees: upserted, rostered, skipped });
    });
    return { employees: upserted, rostered, skipped };
  }
}
