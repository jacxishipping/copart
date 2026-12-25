export const typeDefs = /* GraphQL */ `
  scalar JSON

  enum SortDir {
    asc
    desc
  }

  input LotFilterInput {
    q: String
    make: [String!]
    model: [String!]
    trim: [String!]
    damage: [String!]
    state: [String!]
    fuel: [String!]
    drive: [String!]
    saleStatus: [String!]
    titleState: [String!]
    titleType: [String!]
    keys: [String!]
    bodyStyle: [String!]
    condition: [String!]
    color: [String!]
    yard: [String!]
    saleId: [String!]
    vehicleType: [String!]
    seller: [String!]
    transmission: [String!]
    vin: String
    yearMin: Int
    yearMax: Int
    milesMin: Int
    milesMax: Int
    bidMin: Float
    bidMax: Float
    buyNowMin: Float
    buyNowMax: Float
    retailMin: Float
    retailMax: Float
    dateFrom: String
    dateTo: String
    enriched: Boolean
    hasBuyNow: Boolean
    hasImages: Boolean
  }

  input DealFilterInput {
    minDiscountPct: Float
    minRetail: Float
    maxBid: Float
    shipping: Float
    make: String
    state: String
    damage: String
  }

  type WorkerStatus {
    online: Boolean!
    status: String!
    currentJobName: String
    currentRunId: String
    hostname: String
    lastSeenAt: String
  }

  type CatalogHealth {
    lots: Int!
    sales: Int!
    lastScraped: String
  }

  type HealthStatus {
    status: String!
    version: String!
    db: String!
    catalog: CatalogHealth!
    worker: WorkerStatus!
    time: String!
  }

  type LotMedia {
    images: [String!]!
    thumbs: [String!]!
    hires: [String!]!
    types: [String!]!
    engineVideo: [String!]!
  }

  type DamagePanel {
    panel: String
    severity: String
    area: String
    source: String
  }

  type DamageReport {
    panels: [DamagePanel!]!
    groups: JSON!
    crDamages: [JSON!]!
  }

  type Bid {
    lotNumber: String!
    ts: String!
    amount: Float!
    bidderType: String
  }

  type LotPrice {
    currentBid: Float!
    buyNow: Float
    source: String!
    observedAt: String!
  }

  type PriceSummary {
    count: Int!
    first: Float
    last: Float
    min: Float
    max: Float
    change: Float
    lastObservedAt: String
  }

  type CopartFeeEstimate {
    bid: Float!
    isCleanTitle: Boolean!
    buyerFee: Float!
    virtualBidFee: Float!
    gateFee: Float!
    environmentalFee: Float!
    titleFee: Float!
    totalCopartFees: Float!
    shipping: Float!
    totalOutTheDoor: Float!
    retailValue: Float
    estimatedEquity: Float
    discountPct: Float
    targetMarginPct: Float!
    recommendedMaxBid: Float
  }

  type Recall {
    campaignNumber: String
    component: String
    summary: String
    consequence: String
    remedy: String
    reportDate: String
  }

  type VinDecode {
    vin: String!
    make: String
    model: String
    modelYear: String
    trim: String
    bodyClass: String
    vehicleType: String
    engineCylinders: String
    displacementL: String
    fuelType: String
    driveType: String
    transmissionStyle: String
    manufacturer: String
    plantCountry: String
    gvwr: String
    recalls: [Recall!]!
    cached: Boolean!
    fetchedAt: String!
  }

  type Lot {
    lotNumber: String!
    saleId: String
    auctionDate: String
    yard: String
    yardName: String
    yardState: String
    titleType: String
    titleState: String
    damage: String
    secondaryDamage: String
    condition: String
    odometer: String
    odometerMiles: Int
    year: String
    make: String
    model: String
    trim: String
    bodyStyle: String
    engine: String
    drive: String
    transmission: String
    fuel: String
    color: String
    exteriorColor: String
    interiorColor: String
    keysPresent: String
    currentBid: Float
    buyNow: Float
    retailValue: Float
    minBid: Float
    specialBid: Float
    bidStatus: String
    saleStatus: String
    soldPrice: Float
    soldAt: String
    imageCount: Int
    thumbnailUrl: String
    images: [String!]!
    vin: String
    lotUrl: String
    vehicleType: String
    slug: String
    seller: String
    cylinders: String
    lotDescription: String
    detailEnriched: Boolean!
    scrapedAt: String
    media: LotMedia!
    announcements: JSON
    announcementFlags: [String!]!
    damageReport: DamageReport!
    reserveMet: Boolean
    lotSold: Boolean
    sale: Sale
    bids(limit: Int = 20): [Bid!]!
    prices(limit: Int = 100): [LotPrice!]!
    priceSummary: PriceSummary!
    estimate(bid: Float, shipping: Float = 0, targetMarginPct: Float = 35): CopartFeeEstimate!
    buyNowEstimate(shipping: Float = 0, targetMarginPct: Float = 35): CopartFeeEstimate
    similar(limit: Int = 10): [Lot!]!
    vinDecode(refresh: Boolean = false): VinDecode
  }

  type LotConnection {
    items: [Lot!]!
    total: Int
    page: Int
    perPage: Int!
    pages: Int
    hasMore: Boolean!
    nextCursor: String
  }

  type DealScore {
    score: Int!
    discountPct: Float!
    estimatedEquity: Float
    totalOutTheDoor: Float!
    totalCopartFees: Float!
    recommendedMaxBid: Float
  }

  type DealItem {
    lot: Lot!
    deal: DealScore!
  }

  type DealConnection {
    items: [DealItem!]!
    total: Int!
    page: Int!
    perPage: Int!
    pages: Int!
  }

  type MarketCompStats {
    sampleSize: Int!
    activeWithBids: Int!
    soldCount: Int!
    avgCurrentBid: Float
    medianCurrentBid: Float
    p25CurrentBid: Float
    p75CurrentBid: Float
    avgSoldPrice: Float
    medianSoldPrice: Float
    avgRetailValue: Float
  }

  type MarketComps {
    make: String!
    model: String!
    year: Int
    damage: String
    stats: MarketCompStats!
    comps: [Lot!]!
  }

  type Sale {
    id: String!
    saleDate: String
    yardNumber: String
    yardName: String
    state: String
    saleStatus: String
    inventoryCount: Int
    lotCount: Int!
    scrapedAt: String
    lots(page: Int = 1, perPage: Int = 50): LotConnection!
  }

  type SaleConnection {
    items: [Sale!]!
    total: Int!
    page: Int!
    perPage: Int!
    pages: Int!
  }

  type Yard {
    yard: String!
    yardName: String
    yardState: String
    lotCount: Int!
    salesCount: Int!
    avgCurrentBid: Float
    lots(page: Int = 1, perPage: Int = 50): LotConnection!
  }

  type MakeStat {
    make: String!
    lotCount: Int!
    avgCurrentBid: Float
    models(q: String): [ModelStat!]!
  }

  type ModelStat {
    model: String!
    lotCount: Int!
    avgCurrentBid: Float
    yearMin: String
    yearMax: String
  }

  type FacetBucket {
    value: String!
    count: Int!
  }

  type MileageBand {
    value: String!
    label: String!
    count: Int!
  }

  type FacetsPayload {
    make: [FacetBucket!]!
    damage: [FacetBucket!]!
    saleStatus: [FacetBucket!]!
    yardState: [FacetBucket!]!
    fuel: [FacetBucket!]!
    drive: [FacetBucket!]!
    titleType: [FacetBucket!]!
    condition: [FacetBucket!]!
    mileage: [MileageBand!]!
    generatedAt: String!
  }

  type CatalogCoverage {
    imagesPct: Float!
    enrichedPct: Float!
  }

  type CatalogStats {
    lots: Int!
    sales: Int!
    yards: Int!
    enriched: Int!
    withImages: Int!
    sumCurrentBid: Float!
    avgCurrentBid: Float
    lastScraped: String
    coverage: CatalogCoverage!
    topMakes: [FacetBucket!]!
    topStates: [FacetBucket!]!
  }

  type Watch {
    id: String!
    lotNumber: String!
    note: String
    targetPrice: Float
    belowTarget: Boolean!
    createdAt: String!
    lot: Lot!
  }

  type SavedSearch {
    id: String!
    name: String!
    filters: JSON!
    alertsOn: Boolean!
    createdAt: String!
    updatedAt: String!
  }

  type Alert {
    id: String!
    kind: String!
    subject: String!
    title: String!
    body: String
    sentAt: String
    error: String
    createdAt: String!
  }

  type AlertEvaluationResult {
    created: Int!
    sent: Int!
    failed: Int!
    skipped: Int!
    errors: [String!]!
  }

  type WebhookDelivery {
    id: String!
    event: String!
    status: String!
    statusCode: Int
    attempt: Int!
    durationMs: Int!
    error: String
    createdAt: String!
  }

  type Webhook {
    id: String!
    kind: String!
    url: String!
    chatId: String
    hasSecret: Boolean!
    events: [String!]!
    enabled: Boolean!
    createdAt: String!
    deliveries(limit: Int = 20): [WebhookDelivery!]!
  }

  type WebhookCreated {
    webhook: Webhook!
    secret: String
  }

  type WebhookTestResult {
    ok: Boolean!
    status: Int
    error: String
    attempts: Int!
    durationMs: Int!
  }

  type JobSchedule {
    id: String!
    name: String!
    enabled: Boolean!
    cron: String
    lastRunAt: String
  }

  type JobRun {
    id: String!
    jobName: String!
    status: String!
    trigger: String!
    startedAt: String
    finishedAt: String
    exitCode: Int
    lotsSeen: Int
    lotsWritten: Int
    message: String
    log: String
    createdAt: String!
  }

  type JobsOverview {
    worker: WorkerStatus!
    schedules: [JobSchedule!]!
    runs: [JobRun!]!
  }

  type Query {
    health: HealthStatus!
    lots(
      filter: LotFilterInput
      sort: String = "scrapedAt"
      dir: SortDir = desc
      page: Int = 1
      perPage: Int = 50
      cursor: String
    ): LotConnection!
    lot(lotNumber: String!): Lot
    lotsBatch(lotNumbers: [String!]!): [Lot!]!
    lotsByVin(vin: String!): [Lot!]!
    vinDecode(vin: String!, refresh: Boolean = false): VinDecode!
    deals(filter: DealFilterInput, page: Int = 1, perPage: Int = 25): DealConnection!
    marketComps(
      make: String!
      model: String!
      year: Int
      yearDelta: Int = 2
      damage: String
      limit: Int = 15
    ): MarketComps!
    sales(
      state: String
      yard: String
      status: String
      q: String
      dateFrom: String
      dateTo: String
      sort: String = "saleDate"
      dir: SortDir = asc
      page: Int = 1
      perPage: Int = 50
    ): SaleConnection!
    sale(id: String!): Sale
    yards(state: String, q: String): [Yard!]!
    makes(q: String): [MakeStat!]!
    models(make: String!, q: String): [ModelStat!]!
    facets: FacetsPayload!
    stats: CatalogStats!
    watches: [Watch!]!
    savedSearches: [SavedSearch!]!
    alerts(limit: Int = 30, unsentOnly: Boolean = false): [Alert!]!
    webhooks: [Webhook!]!
    jobs(limit: Int = 40): JobsOverview!
    jobRun(id: String!): JobRun
  }

  type Mutation {
    upsertWatch(lotNumber: String!, targetPrice: Float, note: String): Watch!
    deleteWatch(lotNumber: String!): Boolean!
    createSavedSearch(name: String!, filters: JSON!, alertsOn: Boolean = false): SavedSearch!
    updateSavedSearch(id: String!, name: String, filters: JSON, alertsOn: Boolean): SavedSearch!
    deleteSavedSearch(id: String!): Boolean!
    evaluateAlerts: AlertEvaluationResult!
    createWebhook(
      kind: String!
      url: String!
      chatId: String
      secret: String
      generateSecret: Boolean = false
      events: [String!]
    ): WebhookCreated!
    updateWebhook(id: String!, enabled: Boolean, events: [String!]): Webhook!
    deleteWebhook(id: String!): Boolean!
    testWebhook(id: String!): WebhookTestResult!
    refreshLot(lotNumber: String!): JobRun!
    triggerJob(
      job: String!
      maxLots: Int
      maxYards: Int
      yards: [String!]
      states: [String!]
      lotNumbers: [String!]
    ): JobRun!
    cancelJob(id: String!): Boolean!
  }
`;
