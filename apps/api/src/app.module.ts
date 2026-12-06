import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { randomUUID } from 'crypto';
import { MockGspAdapter, NullHrmsAdapter, nicFromEnv, messagingFromEnv, storageFromEnv } from '@mahisys/integrations';
import { HRMS_ADAPTER, HrmsSyncService } from './modules/platform/hrms-sync.service';
import * as path from 'path';
import { FilesController, STORAGE } from './modules/files/files.controller';
import { PrismaService } from './common/prisma.service';
import { Clock } from './common/clock';
import { als } from './common/context';
import { AllExceptionsFilter } from './common/errors';
import { AuditService } from './modules/platform/audit.service';
import { SettingsService } from './modules/platform/settings.service';
import { NumberSeriesService } from './modules/platform/number-series.service';
import { EventBus } from './modules/platform/events.service';
import { CalendarService } from './modules/platform/calendar.service';
import { RosterService } from './modules/platform/roster.service';
import { MESSAGING_ADAPTERS, NotificationService } from './modules/platform/notification.service';
import { TaskEngine } from './modules/platform/task-engine.service';
import { AuthService } from './modules/platform/auth.service';
import { PermissionGuard } from './modules/platform/guards';
import { ApprovalService } from './modules/platform/approval.service';
import { CustomisationService } from './modules/platform/customisation.service';
import { AdminController, AuthController, TasksController, WorkflowController } from './modules/platform/platform.controller';
import { MastersController } from './modules/masters/masters.controller';
import { EngineeringService } from './modules/engineering/engineering.service';
import { EngineeringController } from './modules/engineering/engineering.controller';
import { StockService } from './modules/stores/stock.service';
import { StoresService } from './modules/stores/stores.service';
import { PostingService } from './modules/accounts/posting.service';
import { ReportsService } from './modules/accounts/reports.service';
import { AccountsController } from './modules/accounts/accounts.controller';
import { PurchaseService } from './modules/purchase/purchase.service';
import { QualityService } from './modules/quality/quality.service';
import { SalesService } from './modules/sales/sales.service';
import { PlanningService } from './modules/planning/planning.service';
import { ProductionService } from './modules/production/production.service';
import { JobworkService } from './modules/jobwork/jobwork.service';
import { MaintenanceService } from './modules/maintenance/maintenance.service';
import { DispatchService } from './modules/dispatch/dispatch.service';
import { EinvoiceService, GSP_ADAPTER } from './modules/dispatch/einvoice.service';
import { FinanceService } from './modules/finance/finance.service';
import { DashboardService } from './modules/dashboard/dashboard.service';
import {
  ComplianceController, DashboardController, DispatchController, FinanceController, JobworkController, MaintenanceController,
  PlanningController, PortalController, ImportController, GstReturnsController, ReportsController, DeviceController, ProductionController, PurchaseController, QualityController, SalesController, StoresController, WebhookController,
} from './modules/operations.controllers';
import { HealthController } from './health.controller';
import { ImportService } from './modules/imports/import.service';
import { BankRecoService } from './modules/accounts/bank-reco.service';
import { NotesService } from './modules/finance/notes.service';
import { CapaService } from './modules/quality/capa.service';
import { RfqService } from './modules/purchase/rfq.service';
import { ReportService } from './modules/reports/report.service';
import { PdfService } from './modules/print/pdf.service';
import { InvoicePrintService } from './modules/print/invoice-print.service';

/**
 * Modular monolith (SPEC §3.3). One Nest module keeps DI simple; module boundaries are kept
 * by folder, by services and by domain events (modules never touch each other's tables
 * except through exported services).
 */
@Module({
  controllers: [
    HealthController, AuthController, TasksController, WorkflowController, AdminController, MastersController, EngineeringController, AccountsController,
    StoresController, PurchaseController, QualityController, SalesController, PlanningController, ProductionController, JobworkController,
    MaintenanceController, DispatchController, FinanceController, DashboardController, WebhookController, PortalController, ComplianceController, ImportController, GstReturnsController, FilesController, ReportsController, DeviceController,
  ],
  providers: [
    PrismaService, Clock, AuditService, SettingsService, NumberSeriesService, EventBus, CalendarService, RosterService, NotificationService,
    TaskEngine, AuthService, ApprovalService, CustomisationService, EngineeringService, StockService, StoresService, PostingService, ReportsService,
    PurchaseService, QualityService, SalesService, PlanningService, ProductionService, JobworkService, MaintenanceService, DispatchService,
    EinvoiceService, FinanceService, DashboardService, ImportService, BankRecoService, NotesService, CapaService, RfqService, ReportService, HrmsSyncService, PdfService, InvoicePrintService,
    // Adapters: mock until MahiSys picks providers (SPEC §18 decisions 4 and 5).
    { provide: GSP_ADAPTER, useFactory: (clock: Clock) => (process.env.GSP_ADAPTER === 'nic' ? nicFromEnv() : new MockGspAdapter(() => clock.now())), inject: [Clock] },
    // WhatsApp (Meta Cloud API), SMS (MSG91), email (SMTP) from env; mock when not configured.
    { provide: MESSAGING_ADAPTERS, useFactory: () => messagingFromEnv(process.env) },
    // Files: Cloud Storage on Google Cloud (STORAGE_ADAPTER=gcs, GCS_BUCKET), local disk otherwise (FILES_DIR).
    { provide: STORAGE, useFactory: () => storageFromEnv(process.env, path.join(process.cwd(), '.files')) },
    { provide: HRMS_ADAPTER, useValue: new NullHrmsAdapter() },
    { provide: APP_GUARD, useClass: PermissionGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // Request context: request id, IP and device for the audit trail.
    consumer
      .apply((req: any, res: any, next: () => void) => {
        const requestId = (req.headers['x-request-id'] as string) || randomUUID();
        res.setHeader('x-request-id', requestId);
        // Security headers (SPEC §14)
        res.setHeader('x-content-type-options', 'nosniff');
        res.setHeader('x-frame-options', 'DENY');
        res.setHeader('referrer-policy', 'no-referrer');
        res.setHeader('cache-control', 'no-store');
        als.run({ requestId, ip: req.ip, device: req.headers['user-agent'] }, next);
      })
      .forRoutes('*');
  }
}
