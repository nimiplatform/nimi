import type { StorefrontSafetyProfile } from './core.js';
import { safetyCopy } from './safety-copy.js';

export function StorefrontSafety({
  profile,
  language,
  version,
}: {
  profile: StorefrontSafetyProfile;
  language: string;
  version: string;
}) {
  const zh = language.toLowerCase().startsWith('zh'),
    c = safetyCopy[zh ? 'zh' : 'en'];
  const values: Readonly<Record<string, string>> = c.value;
  const value = (v: string) => values[v] ?? v;
  const list = (items: readonly string[]) => (items.length ? items.map(value).join(' · ') : c.none);
  const d = profile.data_practices,
    a = profile.ai;
  const facts: readonly [string, string][] = [
    [c.audience, value(profile.intended_audience)],
    [c.content, list(profile.content_descriptors)],
    [c.aiInteraction, a.direct_interaction ? c.aiInteractionOn : c.aiInteractionOff],
    [c.aiNotice, value(a.interaction_notice)],
    [c.riskFeatures, list(a.risk_features)],
    [c.subjectNotice, value(a.subject_notice)],
    [c.network, d.publisher_direct_external_network ? c.networkOn : c.networkOff],
    [c.sensitive, list(d.sensitive_data_categories)],
    [c.telemetry, list(d.telemetry)],
    [c.account, value(d.third_party_account)],
    [c.sharing, value(d.user_content_sharing)],
    [c.commercial, list(d.commercial_features)],
    [c.highImpact, list(profile.high_impact_decision_uses)],
  ];
  return (
    <details className="sf-disclosure">
      <summary>
        {zh ? '查看完整安全声明' : 'Full publisher declaration'} · v{version}
      </summary>
      <dl>
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {a.outputs.map((output) => (
        <section key={output.modality} className="sf-safety-output">
          <h3>
            {c.outputs} · {value(output.modality)}
          </h3>
          <dl>
            {(
              [
                [zh ? '可见范围' : 'Exposure', output.exposure],
                [c.publication, output.publication_control],
                [c.inProductNotice, output.in_product_notice],
                [c.exportMarking, output.export_visible_marking],
                [c.machineMarking, output.machine_readable_marking],
              ] as const
            ).map(([label, v]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value(v)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </details>
  );
}
