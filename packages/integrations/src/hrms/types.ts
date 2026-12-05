/** MahiSys HRMS adapter (SPEC §8.13). The ERP also runs standalone on its own employee/roster tables. */
export interface HrmsEmployee {
  code: string;
  name: string;
  mobile?: string;
  skills: string[];
  hourlyCostPaise: bigint;
}
export interface HrmsRosterEntry {
  employeeCode: string;
  plantCode: string;
  roleCode: string;
  shiftCode: string;
  date: string;
}
export interface HrmsAdapter {
  listEmployees(): Promise<HrmsEmployee[]>;
  roster(date: string): Promise<HrmsRosterEntry[]>;
}
export class NullHrmsAdapter implements HrmsAdapter {
  async listEmployees() { return []; }
  async roster() { return []; }
}
