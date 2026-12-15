/** polyagent preview copy. Keys identify UI roles and stay stable when copy changes. */
export const polyagentMessagesEn = {
  'polyagent.workspace.workbench': 'Trading desk',
  'polyagent.workspace.positions': 'Positions & funds',
  'polyagent.workspace.orders': 'Order ledger',
  'polyagent.workspace.researchAndDecisions': 'Agent decisions',
  'polyagent.workspace.runSettings': 'Strategy & connections',
  'polyagent.workspace.sampleMarketAWillTheExhibition':
    'Sample market A · Will the exhibition open as scheduled?',
  'polyagent.workspace.monitoring': 'Monitoring',
  'polyagent.workspace.sampleMarketBWillTheCommunity':
    'Sample market B · Will the community project finish on time?',
  'polyagent.workspace.awaitingChecks': 'Awaiting checks',
  'polyagent.workspace.sampleMarketCWillTheNew':
    'Sample market C · Will the new version launch this month?',
  'polyagent.workspace.constraintsUnmet': 'Constraints unmet',
  'polyagent.workspace.sampleResearchAssistant': 'Sample research assistant',
  'polyagent.workspace.paperWorkspaceExperimental': 'Paper workspace · experimental',
  'polyagent.main.turnMarketChangesIntoBoundedActions': 'Review fictional market snapshots with paper funds.',
  'polyagent.main.fictionalDataPaperTrading': 'Fictional data · paper trading',
  'polyagent.main.pauseSample': 'Pause sample',
  'polyagent.main.runSample': 'Run sample',
  'polyagent.demoSettings.setBoundariesBeforeStarting': 'Set boundaries before starting',
  'polyagent.demoSettings.paperFundingLimit': 'Paper funding limit',
  'polyagent.demoSettings.researchAssistant': 'Research assistant',
  'polyagent.demoSettings.sampleResearchAssistant': 'Sample research assistant',
  'polyagent.demoSettings.runMode': 'Run mode',
  'polyagent.demoSettings.staticSimulationNoTradingConnection':
    'Static simulation · no trading connection',
  'polyagent.demoSettings.thisPreviewHasNoRealAccountsPrivate':
    "This preview does not connect to real accounts, private keys, wallets, or order signing.",
  'polyagent.demoSettings.backToWorkbench': 'Apply and return to desk',
  'polyagent.main.showingASampleRunningState': 'Showing a sample running state',
  'polyagent.main.samplePaused': 'Sample paused',
  'polyagent.main.thisStatusChangesOnlyOnThisPage':
    "Toggling this status only updates the preview on this page. It does not start trading or scheduled tasks.",
  'polyagent.main.paperFundsAvailable': 'Paper funds available',
  'polyagent.main.usd': 'USD',
  'polyagent.main.paperPositions': 'Paper positions',
  'polyagent.main.records': 'records',
  'polyagent.main.watchlist': 'Watchlist',
  'polyagent.main.fictionalMarkets': 'fictional markets',
  'polyagent.demoMarkets.candidateMarkets': 'Candidate markets',
  'polyagent.demoMarkets.sampleSnapshot': 'Sample snapshot',
  'polyagent.demoMarkets.paperPrice': 'Paper price ',
  'polyagent.demoMarkets.sampleVolume': ' · sample volume ',
  'polyagent.demoDecision.sampleResearchRecordCheckMarketRulesExpiry':
    'Sample research record: check market rules, expiry, and liquidity. No real market data or trading advice is provided.',
  'polyagent.demoDecision.viewSampleResearchRecord': 'View sample research record',
  'polyagent.demoDecision.keepTheFactsAndDecisionsFromThat':
    "Keep a clear record of the snapshot and rationale at each moment",
  'polyagent.demoDecision.readTheFictionalSnapshotAndConfirmIts':
    'Read the fictional snapshot and confirm its timestamp.',
  'polyagent.demoDecision.checkStrategyConditionsFundingLimitsAndPerOrder':
    'Check strategy conditions, funding limits, and per-order constraints.',
  'polyagent.demoDecision.sampleDecisionKeepObservingTakeNoReal':
    'Sample decision: keep observing; take no real action.',
  'polyagent.demoDecision.aQuotedPriceIsNotAGuaranteed':
    'A quoted price is not a guaranteed return. Values here demonstrate the interface only.',
  'polyagent.demoLedger.ordersAndFills': 'Orders and fills',
  'polyagent.demoLedger.currentPositions': 'Current positions',
  'polyagent.demoLedger.market': 'Market',
  'polyagent.demoLedger.side': 'Side',
  'polyagent.demoLedger.quantity': 'Quantity',
  'polyagent.demoLedger.status': 'Status',
  'polyagent.demoLedger.sampleMarketA': 'Sample market A',
  'polyagent.demoLedger.yesSample': 'Yes · sample',
  'polyagent.demoLedger.paperRecord': 'Paper record',
  'polyagent.demoLedger.thisSavedLedgerDoesNotRepresentExchange':
    'This saved ledger does not represent exchange orders or actual positions.',
  'polyagent.preview.notice':
    'Static product preview · markets, funds, and orders are fictional paper examples. No wallet connection, investment advice, or trades.',
  'polyagent.scan.action': "Scan sample markets",
  'polyagent.scan.status': "Checked {total} fictional markets. {count} passed the price and liquidity checks.",
  'polyagent.scan.minimum': "Minimum entry price",
  'polyagent.scan.maximum': "Maximum entry price",
  'polyagent.scan.depth': "Minimum liquidity (USD)",
  'polyagent.scan.outside': "Outside price range",
  'polyagent.scan.thin': "Insufficient liquidity",
  'polyagent.scan.passed': "Both checks passed",
  'polyagent.scan.quote': "Best ask {price} · liquidity {liquidity} USD",
  'polyagent.scan.hint': "Scan the sample data again after changing the range. This preview checks two conditions and places no orders.",
  'polyagent.scan.range': "Price range {min} – {max} · minimum liquidity {liquidity} USD",
} as const;
