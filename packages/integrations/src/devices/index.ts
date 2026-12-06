/**
 * Shop-floor devices (SPEC §12): machine PLC / IoT gateway and weighbridge. Adapter interfaces only
 * in v1 (SPEC §18 #7: machine integration is a paid add-on). Gateways push readings to
 * POST /integrations/machine-events; weighbridges are read on demand.
 */
export interface MachineReading {
  machineCode: string;
  at: string; // ISO
  status?: 'running' | 'idle' | 'down';
  pieceCount?: number; // cumulative counter from the PLC
  runHours?: number; // cumulative hour meter
}

export interface MachineGateway {
  /** Pull mode: latest readings since a cursor (MQTT / REST gateway). */
  poll(since?: string): Promise<MachineReading[]>;
}

export interface WeighbridgeReading { gross_kg: number; tare_kg?: number; at: string; ticket?: string }

export interface Weighbridge {
  read(): Promise<WeighbridgeReading>;
}

export class ManualWeighbridge implements Weighbridge {
  constructor(private readonly value: () => number) {}
  async read() {
    return { gross_kg: this.value(), at: new Date().toISOString() };
  }
}
