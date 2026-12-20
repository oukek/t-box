import type { TranslationPort } from '@t-box/images-server'
import type { LedgerRecognitionPort } from '@t-box/ledger-server'
import type { DataSource } from 'typeorm'
import type { ConfigurationService } from '../admin/service.js'
import type { WechatAccountConfiguration } from '../identity/wechat-configuration.js'
import type { MemoryCache } from '../memory/cache.js'
import type { PaymentConfiguration } from '../payments/configuration.js'
import type { PaymentGateway } from '../payments/gateway.js'
import type { WechatAuthorization } from '../payments/wechat-authorization.js'
import { BabyDiaryService } from '@t-box/baby-diary-server'
import { calculatorBackend } from '@t-box/calculator-server'
import { calendarCreateAction, calendarNotifications, calendarSearchProvider, CalendarService } from '@t-box/calendar-server'
import { converterBackend } from '@t-box/converter-server'
import { FinanceService } from '@t-box/ledger-server/finance/service'
import { LedgerAccess } from '@t-box/ledger-server/ledgers/access'
import { LedgerService } from '@t-box/ledger-server/ledgers/service'
import { StatisticsService } from '@t-box/ledger-server/statistics/service'
import { MomentsService } from '@t-box/moments-server'
import { NotesService } from '@t-box/notes-server'
import { createCreativeModel, ShopCatalog, ShopToolsService } from '@t-box/shop-tools-server'
import { timeNotifications, TimeService } from '@t-box/time-server'
import { TodoService } from '@t-box/todo-server'
import { WhiteboardService } from '@t-box/whiteboard-server'
import sharp from 'sharp'
import { createVault, loadEncryptionKey } from '../admin/crypto.js'
import { ResourceAccessRegistry } from '../agent/access.js'
import { applicationActor } from '../application-platform/actor-context.js'
import { ApplicationCatalogMonitor } from '../application-platform/catalog-monitor.js'
import {
  builtinKinds,
  deployedApplications,
  deploymentIssues,
  publicationPolicy,
} from '../application-platform/catalog.js'
import { HostDownloadConfiguration } from '../application-platform/download-settings.js'
import { ApplicationPlatform } from '../application-platform/service.js'
import { ApplicationMarketPolicy } from '../application-platform/settings.js'
import { dispatchAccountLifecycle } from '../applications/account-lifecycle.js'
import { creativeServices } from '../applications/creative-services.js'
import { meteredApplicationText } from '../applications/metered-text.js'
import { createApplicationResourceAdapters } from '../applications/registry.js'
import { ProviderConcurrency } from '../billing/concurrency.js'
import { BillingPricingService } from '../billing/pricing.js'
import { BillingService } from '../billing/service.js'
import { ConversationArchive } from '../chat/archive.js'
import { applicationSettings } from '../config.js'
import { DesktopService } from '../desktop/service.js'
import { ErrorCode } from '../error-codes.js'
import { AvatarService } from '../identity/avatars.js'
import { LoginHandoffService } from '../identity/login-handoff.js'
import { PhoneConfiguration } from '../identity/phone-configuration.js'
import { PhoneLoginService } from '../identity/phone.js'
import { AccountSecurityService } from '../identity/security.js'
import { IdentityService } from '../identity/service.js'
import { WechatLoginService } from '../identity/wechat-login.js'
import { MemoryService } from '../memory/store.js'
import { ModelCallAudit } from '../models/audit.js'
import { NotificationService } from '../notifications/service.js'
import { OperationsService } from '../operations/service.js'
import { WechatCheckoutLinks } from '../payments/checkout-links.js'
import { PaymentReconciliationService } from '../payments/reconciliation.js'
import { PaymentRefundService } from '../payments/refunds.js'
import { PaymentService } from '../payments/service.js'
import { PromotionCreativeService } from '../promotions/creatives.js'
import { PromotionService } from '../promotions/service.js'
import { ImageTools } from '../resources/images.js'
import { PrivateApplicationFiles } from '../resources/private-files.js'
import { ResourceService } from '../resources/service.js'
import { CustomerSupportService } from '../support/service.js'
import { TaskStore } from '../tasks/store.js'

export class PlatformService {
  readonly shopCatalog: ShopCatalog

  readonly memory: MemoryService
  readonly applicationCatalogUpdates: ApplicationCatalogMonitor
  readonly applications: ApplicationPlatform
  readonly desktop: DesktopService
  readonly privateFiles: PrivateApplicationFiles
  readonly moments: MomentsService
  readonly babyDiary: BabyDiaryService
  readonly todo: TodoService
  readonly calendar: CalendarService
  readonly time: TimeService
  readonly pricing: BillingPricingService
  readonly support: CustomerSupportService
  readonly billing: BillingService
  readonly providerConcurrency: ProviderConcurrency
  readonly payments: PaymentService
  readonly refunds: PaymentRefundService
  readonly paymentReconciliation: PaymentReconciliationService
  readonly tasks: TaskStore
  readonly notifications: NotificationService
  readonly operations: OperationsService
  readonly loginHandoff: LoginHandoffService
  readonly phoneConfiguration: PhoneConfiguration
  readonly phoneLogin: PhoneLoginService
  readonly identity: IdentityService
  readonly promotions: PromotionService
  readonly wechatLogin?: WechatLoginService
  readonly avatars: AvatarService
  readonly checkoutLinks?: WechatCheckoutLinks
  readonly accountSecurity: AccountSecurityService
  readonly access: LedgerAccess
  readonly ledgers: LedgerService
  readonly statistics: StatisticsService
  readonly recognition: LedgerRecognitionPort
  readonly translation: TranslationPort
  readonly finance: FinanceService
  readonly resources: ResourceService
  readonly conversations: ConversationArchive
  readonly images: ImageTools
  constructor(
    source: DataSource,
    configuration?: ConfigurationService,
    gateway?: PaymentGateway,
    readonly paymentConfiguration?: PaymentConfiguration,
    readonly wechatAuthorization?: WechatAuthorization,
    resources?: ResourceService,
    memoryCache?: MemoryCache,
    wechatAccount?: WechatAccountConfiguration,
  ) {
    this.memory = new MemoryService(
      source,
      memoryCache,
      configuration?.configuration,
    )
    this.applicationCatalogUpdates = new ApplicationCatalogMonitor(source)
    this.applications = new ApplicationPlatform(
      source,
      deployedApplications,
      builtinKinds,
      {
        ...publicationPolicy(applicationSettings().delivery),
        deploymentIssues,
        marketPolicy: new ApplicationMarketPolicy(source, configuration?.cache),
        downloads: new HostDownloadConfiguration(source, configuration?.cache),
      },
    )
    this.privateFiles = new PrivateApplicationFiles(source, this.applications)
    this.babyDiary = new BabyDiaryService(
      source,
      this.privateFiles.port('baby-diary'),
    )
    this.privateFiles.bind('baby-diary', this.babyDiary.mediaPolicy)
    this.applications.bind('baby-diary', this.babyDiary.backend())
    this.applications.bind('calculator', calculatorBackend)
    this.applications.bind('converter', converterBackend)
    this.moments = new MomentsService(source)
    this.applications.bind('moments', this.moments.backend())
    const notes = new NotesService(source)
    this.applications.bind('notes', notes.backend())
    this.applications.search.register(notes.searchProvider())
    this.todo = new TodoService(source)
    this.applications.bind('todo', this.todo.backend())
    this.shopCatalog = new ShopCatalog(source)
    this.applications.bind('shop-tools', new ShopToolsService(source, (r) => createCreativeModel(creativeServices(this, configuration, 'shop-tools', r))).backend())
    this.desktop = new DesktopService(source, this.applications)
    this.calendar = new CalendarService(source, configuration?.cache)
    this.applications.writes.register(calendarCreateAction(this.calendar))
    this.applications.search.register(calendarSearchProvider(this.calendar))
    this.time = new TimeService(source)
    this.support = new CustomerSupportService(source, configuration?.cache)
    this.billing = new BillingService(
      source,
      configuration?.configuration,
      configuration?.cache,
    )
    this.pricing = new BillingPricingService(this.billing.catalog)
    this.providerConcurrency = new ProviderConcurrency(source)
    this.payments = new PaymentService(source, this.billing, gateway)
    if (paymentConfiguration) {
      this.checkoutLinks = new WechatCheckoutLinks(source, this.payments, paymentConfiguration)
    }
    this.refunds = new PaymentRefundService(source, this.billing, gateway)
    this.paymentReconciliation = new PaymentReconciliationService(
      source,
      gateway,
      paymentConfiguration,
    )
    this.tasks = new TaskStore(source)
    const notificationSources = [calendarNotifications(this.calendar), timeNotifications(this.time)]
    this.notifications = new NotificationService(source, async (userId, since) =>
      (await Promise.all(notificationSources.map((provider) => provider.reminders(userId, since)))).flat(), notificationSources)
    this.operations = new OperationsService(source)
    // Runtime composition always supplies the WeChat account. Internal service
    // fixtures can construct the platform without an external identity provider.
    this.identity = new IdentityService(source, (db, userId) =>
      dispatchAccountLifecycle('registered', db, userId), wechatAccount ? 'wechat' : 'internal', (db, userId) => dispatchAccountLifecycle('deactivated', db, userId))
    this.phoneConfiguration = new PhoneConfiguration(this.identity.source, createVault(loadEncryptionKey()))
    this.phoneLogin = new PhoneLoginService(this.identity, loadEncryptionKey(), () => this.phoneConfiguration.runtime())
    this.loginHandoff = new LoginHandoffService(source, this.identity)
    this.resources = resources ?? new ResourceService(source)
    this.promotions = new PromotionService(source, wechatAccount, new PromotionCreativeService(source, this.resources.storage))
    if (wechatAccount) {
      this.wechatLogin = new WechatLoginService(wechatAccount, this.identity, undefined, this.promotions)
    }
    this.accountSecurity = new AccountSecurityService(this.identity)
    this.access = new LedgerAccess(source, this.identity)
    this.ledgers = new LedgerService(this.access)
    this.statistics = new StatisticsService(this.access)
    this.finance = new FinanceService(this.access, this.statistics)
    const modelAudit = new ModelCallAudit(source)
    const checkQuota = async (userId: string) => {
      const wallet = await this.billing.wallet(userId)
      if (wallet.mode === 'charge' && Number(wallet.available) <= 0) {
        throw ErrorCode.QUOTA_INSUFFICIENT()
      }
    }
    const boards = new WhiteboardService(source, (r) => {
      const actor = applicationActor.getStore()
      if (!actor || actor.clientPlatform === 'ios' || !configuration || this.applications.subject(actor.user.id, r.appId) !== r.subject) {
        return
      }
      const userId = actor.user.id
      return {
        available: async () => {
          await checkQuota(userId)
          return !!await configuration.runtime('conversation', { supportsVision: false, peek: true })
        },
        limit: () => this.identity.limit('diagram:' + userId, 12),
        previous: (id) => modelAudit.previousAnalysis(id, userId),
        record: (id, result) => modelAudit.analysis(id, userId, result, true),
        text: (operationId, input, signal) => meteredApplicationText(
          { configuration, billing: this.billing, concurrency: this.providerConcurrency },
          { userId, appId: r.appId, operationId },
          input,
          signal,
          8192,
          true,
        ),
      }
    })
    this.applications.bind('whiteboard', boards.backend())
    this.applications.search.register(boards.searchProvider())
    this.translation = {
      limit: (userId) => this.identity.limit('capture-translation:' + userId, 20),
      check: checkQuota,
      previous: (userId, id) => modelAudit.previousAnalysis(id, userId),
      record: (userId, id, result) => modelAudit.analysis(id, userId, result, true),
      text: (userId, operationId, input, signal) => meteredApplicationText(
        { configuration, billing: this.billing, concurrency: this.providerConcurrency },
        { userId, appId: 'images', operationId },
        input,
        signal,
        8192,
        true,
      ),
    }
    this.recognition = {
      recordAnalysis: (actor, id, result) => modelAudit.analysis(id, actor.user.id, result),
      check: (actor) => checkQuota(actor.user.id),
      async normalize(bytes) {
        try {
          const image = sharp(bytes, { limitInputPixels: 40_000_000, animated: false })
          const metadata = await image.metadata()
          if (!['jpeg', 'png', 'webp'].includes(metadata.format || '')) {
            throw ErrorCode.IMAGE_REQUIRED()
          }
          return await image.rotate().resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).jpeg({ quality: 88 }).toBuffer()
        } catch {
          throw ErrorCode.IMAGE_REQUIRED('请提供清晰的 JPEG、PNG 或 WebP 图片')
        }
      },
      upload: async (actor, name, bytes) => this.resources.createPrivateImage(actor, name, await this.recognition.normalize(bytes)),
      imageUrl: (actor, resourceId) => this.resources.privateImageModelInput(actor, resourceId),
      text: (actor, input, operationId, signal, outputTokenBudget = 4096) => meteredApplicationText({ configuration, billing: this.billing, concurrency: this.providerConcurrency }, { userId: actor.user.id, appId: 'ledger', operationId }, input, signal, outputTokenBudget, true),
    }
    this.avatars = new AvatarService(this.identity, this.resources)
    this.conversations = new ConversationArchive(
      source,
      new ResourceAccessRegistry(createApplicationResourceAdapters(this)),
      this.memory,
    )
    this.images = new ImageTools(
      this.resources,
      configuration,
      this.billing,
      this.providerConcurrency,
    )
  }
}
