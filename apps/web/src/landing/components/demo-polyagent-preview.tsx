import { useAppPreviewLocale } from '../i18n/app-preview-locale.js';
import { useState } from 'react';
import { Activity, BookOpen, Bot, Layers3, Pause, Play, Settings2, Wallet } from 'lucide-react';
import type { RemainingPreviewMeta } from '../content/landing-content.remaining-apps.js';
import { PreviewButton } from './demo-third-party-shared.js';
import { PreviewHeading, PreviewNav, RemainingPreview } from './demo-remaining-shared.js';

/** PolyAgent's teal operational desk. All markets and amounts below are fictional paper examples. */
export function DemoPolyagentPreview({ content }: { content: RemainingPreviewMeta }) {
  const { t } = useAppPreviewLocale();
  const [view, setView] = useState('desk');
  const [running, setRunning] = useState(false);
  const [policy, setPolicy] = useState({ min: 0.9, max: 0.98, liquidity: 1000 });
  const [minimum, setMinimum] = useState(String(policy.min));
  const [scanned, setScanned] = useState(false);
  const [selected, setSelected] = useState(0);
  const nav = [
    { id: 'desk', label: t('polyagent.workspace.workbench'), Icon: Activity },
    { id: 'positions', label: t('polyagent.workspace.positions'), Icon: Wallet },
    { id: 'orders', label: t('polyagent.workspace.orders'), Icon: Layers3 },
    { id: 'decisions', label: t('polyagent.workspace.researchAndDecisions'), Icon: BookOpen },
    { id: 'settings', label: t('polyagent.workspace.runSettings'), Icon: Settings2 },
  ];
  const markets = [
    {
      title: t('polyagent.workspace.sampleMarketAWillTheExhibition'),
      price: 0.92,
      liquidity: 1800,
      volume: '1,200',
    },
    {
      title: t('polyagent.workspace.sampleMarketBWillTheCommunity'),
      price: 0.94,
      liquidity: 820,
      volume: '860',
    },
    {
      title: t('polyagent.workspace.sampleMarketCWillTheNew'),
      price: 0.81,
      liquidity: 2200,
      volume: '2,100',
    },
  ];
  const checks = markets.map(market => {
    const issues = [];
    if (market.price < policy.min || market.price > policy.max) issues.push(t('polyagent.scan.outside'));
    if (market.liquidity < policy.liquidity) issues.push(t('polyagent.scan.thin'));
    return issues;
  });
  const market = markets[selected]!;
  return (
    <RemainingPreview content={content} kind="polyagent">
      <div className="rp-shell">
        <PreviewNav
          content={content}
          items={nav}
          active={view}
          onSelect={id => {
            setMinimum(String(policy.min));
            setView(id);
          }}
          footer={
            <>
              <Bot size={25} />
              <strong>{t('polyagent.workspace.sampleResearchAssistant')}</strong>
              <small>{t('polyagent.workspace.paperWorkspaceExperimental')}</small>
            </>
          }
        />
        <div role="region" aria-label={content.name} className="rp-main rp-page">
          <PreviewHeading
            title={nav.find((x) => x.id === view)!.label}
            description={t('polyagent.main.turnMarketChangesIntoBoundedActions')}
          >
            <span className="pa-demo-mode">{t('polyagent.main.fictionalDataPaperTrading')}</span>
            <PreviewButton primary onClick={() => setRunning(!running)}>
              {running ? <Pause size={15} /> : <Play size={15} />}{' '}
              {running ? t('polyagent.main.pauseSample') : t('polyagent.main.runSample')}
            </PreviewButton>
          </PreviewHeading>
          {view === 'settings' ? (
            <form className="pa-demo-settings" onSubmit={e => {
              e.preventDefault();
              const values = new FormData(e.currentTarget);
              setPolicy({
                min: Number(values.get('min')),
                max: Number(values.get('max')),
                liquidity: Number(values.get('liquidity')),
              });
              setScanned(false);
              setView('desk');
            }}>
              <h2>{t('polyagent.demoSettings.setBoundariesBeforeStarting')}</h2>
              <label>
                {t('polyagent.scan.minimum')}
                <input type="number" name="min" min="0.5" max="0.999" step="0.001" required
                  value={minimum} onChange={e => setMinimum(e.target.value)} />
              </label>
              <label>
                {t('polyagent.scan.maximum')}
                <input type="number" name="max" min={minimum} max="0.999" step="0.001" required defaultValue={policy.max} />
              </label>
              <label>
                {t('polyagent.scan.depth')}
                <input type="number" name="liquidity" required min="0" max="1000000000" defaultValue={policy.liquidity} />
              </label>
              <p>{t('polyagent.scan.hint')}</p>
              <PreviewButton type="submit" primary>
                {t('polyagent.demoSettings.backToWorkbench')}
              </PreviewButton>
            </form>
          ) : view === 'desk' ? (
            <>
              <div className="pa-demo-status">
                <span className={running ? 'pa-demo-running' : ''} />
                <div>
                  <strong>
                    {running
                      ? t('polyagent.main.showingASampleRunningState')
                      : t('polyagent.main.samplePaused')}
                  </strong>
                  <p>{t('polyagent.main.thisStatusChangesOnlyOnThisPage')}</p>
                </div>
              </div>
              <div className="pa-demo-summary">
                <div>
                  <small>{t('polyagent.main.paperFundsAvailable')}</small>
                  <strong>
                    100.00 <span>{t('polyagent.main.usd')}</span>
                  </strong>
                </div>
                <div>
                  <small>{t('polyagent.main.paperPositions')}</small>
                  <strong>
                    {'1 '}
                    <span>{t('polyagent.main.records')}</span>
                  </strong>
                </div>
                <div>
                  <small>{t('polyagent.main.watchlist')}</small>
                  <strong>
                    {'3 '}
                    <span>{t('polyagent.main.fictionalMarkets')}</span>
                  </strong>
                </div>
              </div>
              <section className="pa-demo-markets">
                <div className="rp-section-heading">
                  <h2>{t('polyagent.demoMarkets.candidateMarkets')}</h2>
                  <PreviewButton onClick={() => setScanned(true)} disabled={scanned}>
                    {t('polyagent.scan.action')}
                  </PreviewButton>
                </div>
                <p>{t('polyagent.scan.range', policy)}</p>
                {scanned && <p role="status">{t('polyagent.scan.status', {
                  total: markets.length, count: checks.filter(issues => !issues.length).length,
                })}</p>}
                {markets.map((m, i) => (
                  <button
                    type="button"
                    key={m.title}
                    aria-pressed={selected === i}
                    onClick={() => setSelected(i)}
                  >
                    <div>
                      <h3>{m.title}</h3>
                      <p>
                        {t('polyagent.demoMarkets.paperPrice')}
                        {m.price} {t('polyagent.demoMarkets.sampleVolume')}
                        {m.volume}
                      </p>
                    </div>
                    <span>{scanned
                      ? checks[i]!.length ? t('polyagent.workspace.constraintsUnmet') : t('polyagent.scan.passed')
                      : t('polyagent.workspace.awaitingChecks')}</span>
                  </button>
                ))}
              </section>
              <section className="pa-demo-decision">
                <h2>{market.title}</h2>
                <p>{t('polyagent.scan.quote', { price: market.price, liquidity: market.liquidity })}</p>
                {scanned && <p>{checks[selected]!.join(' · ') || t('polyagent.scan.passed')}</p>}
                <p>{t('polyagent.demoDecision.sampleResearchRecordCheckMarketRulesExpiry')}</p>
                <PreviewButton onClick={() => setView('decisions')}>
                  {t('polyagent.demoDecision.viewSampleResearchRecord')}
                </PreviewButton>
              </section>
            </>
          ) : view === 'decisions' ? (
            <section className="pa-demo-decision">
              <h2>{t('polyagent.demoDecision.keepTheFactsAndDecisionsFromThat')}</h2>
              <p>{market.title}</p>
              <p>{t('polyagent.scan.range', policy)}</p>
              <p>{t('polyagent.scan.quote', { price: market.price, liquidity: market.liquidity })}</p>
              {scanned && <p>{checks[selected]!.join(' · ') || t('polyagent.scan.passed')}</p>}
              <ol>
                <li>{t('polyagent.demoDecision.readTheFictionalSnapshotAndConfirmIts')}</li>
                <li>
                  {t('polyagent.demoDecision.checkStrategyConditionsFundingLimitsAndPerOrder')}
                </li>
                <li>{t('polyagent.demoDecision.sampleDecisionKeepObservingTakeNoReal')}</li>
              </ol>
              <p>{t('polyagent.demoDecision.aQuotedPriceIsNotAGuaranteed')}</p>
            </section>
          ) : (
            <section className="pa-demo-ledger">
              <h2>
                {view === 'orders'
                  ? t('polyagent.demoLedger.ordersAndFills')
                  : t('polyagent.demoLedger.currentPositions')}
              </h2>
              <div className="rp-table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>{t('polyagent.demoLedger.market')}</th>
                      <th>{t('polyagent.demoLedger.side')}</th>
                      <th>{t('polyagent.demoLedger.quantity')}</th>
                      <th>{t('polyagent.demoLedger.status')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>{t('polyagent.demoLedger.sampleMarketA')}</td>
                      <td>{t('polyagent.demoLedger.yesSample')}</td>
                      <td>{'10'}</td>
                      <td>{t('polyagent.demoLedger.paperRecord')}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p>{t('polyagent.demoLedger.thisSavedLedgerDoesNotRepresentExchange')}</p>
            </section>
          )}
        </div>
      </div>
    </RemainingPreview>
  );
}
