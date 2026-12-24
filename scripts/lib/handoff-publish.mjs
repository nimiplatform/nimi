import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { write, load } from './handoff-docs.mjs';

export function appIndex(apps, observed) {
  return apps.products.map(({ page, detail: d, webEntry: b }) => {
    const web = d.web?.version;
    const evidence = observed?.observations.find(
      ([slug, v]) => slug === d.slug && v === web && b?.shellVersion === observed.shell,
    );
    const outcome = evidence?.[2];
    const tasks = {
      'public-sample-login': 'read-only research sample',
      'draft-login': 'edit a draft and reload in the same browser',
      'drawing-sample': 'open the built-in demo, switch to mobile preview and inspect HTML',
    };
    const preview = Object.hasOwn(tasks, outcome) && b?.accessMode === 'guest-preview';
    const login = outcome === 'sign-in-dialog' && b?.accessMode === 'auth-required';
    const blocked =
      !!d.blocked ||
      ['blocked', 'pending'].includes(d.detail_status) ||
      b?.status === 'BLOCKED' ||
      outcome === 'shell-timeout';
    return {
      id: d.app_id,
      slug: d.slug,
      page,
      names: d.names,
      summaries: d.summaries,
      origin: d.origin,
      status: d.detail_status,
      blocked: d.blocked,
      revision: d.active_revision,
      desktop: d.pc_target_releases,
      web: web || null,
      hosted: d.web?.url || null,
      mode: b?.mode,
      access: b?.accessMode,
      shell: b?.shellVersion,
      journey: !web ? null : blocked ? 'BLOCKED' : login || preview ? 'VERIFIED' : 'NOT-VERIFIED',
      observed: evidence ? { outcome, from: observed.from, to: observed.to } : null,
      guest: preview && !blocked ? tasks[outcome] : null,
      authenticatedUse: 'NOT-VERIFIED',
      installAndRun: 'NOT-VERIFIED',
    };
  });
}

export function changes(old, now) {
  const hasDomain = (d) => (Array.isArray(now?.selectedDomains) ? now.selectedDomains.includes(d) : true);
  const result = {
    previous: old?.id || null,
    selectedDomains: now?.selectedDomains || ['manuscripts', 'product', 'developer', 'ecosystem'],
    added: [],
    removed: [],
    changed: [],
    packages: [],
    withdrawalReview: [],
    facts: [],
    domains: [],
    manuscriptsChanged: [],
    impactedDocsTopics: hasDomain('developer') ? now?.impactedDocsTopics || [] : [],
  };
  if (hasDomain('ecosystem') && !now.offline) {
    const previousApps = old?.comparison?.apps ?? old?.apps ?? [];
    for (const row of now.apps || []) {
      const before = previousApps.find((r) => r.id === row.id);
      if (!before) result.added.push(row.id);
      else {
        const fields = Object.keys({ ...before, ...row }).filter((k) => !isDeepStrictEqual(before[k], row[k]));
        if (fields.length) result.changed.push({ id: row.id, slug: row.slug, fields, previousWeb: before.web, currentWeb: row.web });
        if ((before.web && !row.web) || Object.keys(before.desktop || {}).some((k) => !row.desktop?.[k])) {
          result.withdrawalReview.push(row.id);
        }
      }
      if (row.blocked || row.status === 'blocked') result.withdrawalReview.push(row.id);
    }
    for (const row of previousApps) {
      if (!(now.apps || []).some((r) => r.id === row.id)) result.removed.push(row.id);
    }
  }
  if (hasDomain('developer')) {
    for (const key of Object.keys({ ...old?.packages, ...now.packages })) {
      const from = old?.packages?.[key];
      const to = now.packages?.[key];
      if (from !== to) result.packages.push({ key, from, to });
    }
  }
  if (hasDomain('product') && !now.offline && now.domains?.product?.installerInventoryStatus !== 'PENDING') {
    for (const entry of old?.comparison?.downloads ?? old?.downloads ?? []) {
      if (!(now.downloads || []).some((r) => r.target === entry.target && r.sha256 === entry.sha256)) {
        result.withdrawalReview.push(entry.target + ' ' + entry.version);
      }
    }
  }
  for (const [file, hash] of Object.entries(now.facts || {})) {
    if (old?.facts?.[file] !== hash) result.facts.push(file);
  }
  for (const [domain, info] of Object.entries(now.domains || {})) {
    const before = old?.domains?.[domain] ?? old?.inheritedDomains?.[domain];
    if (before?.domainDigest !== info.domainDigest) result.domains.push(domain);
  }
  if (hasDomain('manuscripts')) {
    for (const [doc, sha] of Object.entries(now.manuscripts || {})) {
      if (old?.manuscripts?.[doc] !== sha) result.manuscriptsChanged.push(doc);
    }
  }
  result.withdrawalReview = [...new Set([...result.withdrawalReview, ...result.removed])];
  return result;
}

export function guard(file, bytes) {
  assert(path.basename(file) !== 'AGENTS.md', file);
  assert(
    !/(?:^|\/)(?:\.env(?:\..*)?|node_modules|\.git|\.npmrc|\.DS_Store|\.nimi|[^/]*\.(?:pem|p12|key|log))(?:\/|$)/iu.test(
      file,
    ),
    file,
  );
  if (/\.(?:jpg|png|ico|gif)$/iu.test(file)) return;
  const data = bytes.toString('utf8');
  const secret =
    /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:github_pat_|gh[pousr]_|npm_|sk-(?:proj-)?)[\w-]{28,}|AKIA[A-Z0-9]{16}|(?:Bearer|Basic) [\w+./-]{28,}|\/Users\/[^/\s]+\/|\/private\/tmp\/|https?:\/\/[^/\s:@]+:[^/\s]+@|(?:[?&](?:access_token|signature|x-amz-signature|refresh_token)=)[^\s"'<>&]{10,}/iu;
  assert(!secret.test(data) && !data.includes('\0'), 'Sensitive or unexpected content in ' + file);
}

export function publish(out, stage, latest, previous, document, uid) {
  const dest = path.join(out, latest.snapshot);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const temp = path.join(out, '.prepare-' + uid);
  fs.mkdirSync(temp);
  try {
    fs.cpSync(stage, path.join(temp, 'snapshot'), { recursive: true, force: false, errorOnExist: true });
    write(temp, 'HANDOFF.md', document);
    write(temp, 'latest.json', latest);
    const now = path.join(out, 'latest.json');
    assert.equal(fs.existsSync(now) ? load(now).id : null, previous?.id || null, 'Newer snapshot already active');
    assert(!fs.existsSync(dest), 'Existing snapshot');
    fs.renameSync(path.join(temp, 'snapshot'), dest);
    for (const file of ['latest.json', 'HANDOFF.md']) {
      fs.renameSync(path.join(temp, file), path.join(out, file));
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

export function handoff(s, home, index, tools, docsBasis, manuscripts, delta, root) {
  const dir = root ? 'snapshots/' + s.id + '/' : '';
  const link = (label, p) => `[${label}](${dir}${p})`;
  const hasDomain = (d) => s.selectedDomains.includes(d);
  const web = index.filter((a) => a.web);
  const action = (a) =>
    !a.web
      ? '无 Web 入口'
      : a.journey === 'BLOCKED'
        ? 'BLOCKED · ' + (a.observed?.outcome || '复查部署')
        : a.journey !== 'VERIFIED'
          ? 'NOT-VERIFIED'
          : a.observed?.outcome === 'drawing-sample'
            ? 'VERIFIED · 样例、手机预览、HTML'
            : a.observed?.outcome === 'draft-login'
              ? 'VERIFIED · 编辑和刷新，模型需登录'
              : a.guest
                ? 'VERIFIED · 只读样例，个人项目需登录'
                : 'VERIFIED · 登录框';

  const inheritedNote = (domain) => {
    const info = s.inheritedDomains?.[domain];
    return info
      ? `：本轮未核验，请查基线快照 \`${info.inheritedFromSnapshotId}\`（\`domainDigest: ${info.domainDigest.slice(0, 16)}…\`）`
      : '：本轮未包含';
  };

  return `# Nimi 长期工程事实与母本交接（Schema v2）

生成于 ${s.generatedAt}。源码目标 **${s.version} ${s.channel}**（导出模式：**${s.offline ? 'OFFLINE 仓内事实' : '所选域在线核验'}**；包含域：\`${s.selectedDomains.join(', ')}\`）。${
    !hasDomain('product')
      ? s.inheritedDomains?.product
        ? `产品发行域沿用基线快照 \`${s.inheritedDomains.product.inheritedFromSnapshotId}\`。`
        : '本轮未刷新产品发行域。'
      : home?.complete
        ? '双平台更新清单签名与来源一致。'
        : '线上签名清单未确认一致或处于离线模式，暂停直接更新安装器推荐。'
  } 安装包二进制核验 **${home?.inventory?.status || 'SKIPPED'}**。

快照 \`snapshots/${s.id}/\`  
主仓 Git 基线 \`${s.sourceRevision}\`  
产品发行来源 \`${s.productRevision || '未确认'}\`  
应用目录版本 \`${s.storefrontRevision || '未采集'}\`

## 先看风险与边界

${s.warnings.map((w) => '- ' + w).join('\n') || '- 没有自动发现的冲突。'}
- 公共网站与官方 Docs 网站（\`docs.nimi.ai\`）正文创作、导航和构建归属 \`nimi-creative\`；主仓仅交付思想母本与可验证工程事实，不再复制整套旧 Docs 网站或机械替换教程版本字符串。
- 登录后业务、主电脑授权、付费推理、安装后运行均需另验。\`VERIFIED\` 仅覆盖每条记录写明的操作。

## 四类交接索引

1. **思想母本（\`manuscripts/\`）**${
    hasDomain('manuscripts')
      ? `：${link('域清单', 'manuscripts/manifest.json')} · Philosophy ${link('中文', 'manuscripts/PHILOSOPHY.zh-CN.md')} / ${link('EN', 'manuscripts/PHILOSOPHY.md')} · Vision ${link('中文', 'manuscripts/VISION.zh-CN.md')} / ${link('EN', 'manuscripts/VISION.md')} · README ${link('中文', 'manuscripts/README.zh-CN.md')} / ${link('EN', 'manuscripts/README.md')}`
      : inheritedNote('manuscripts')
  }
2. **产品与发行事实（\`product/\`）**${
    hasDomain('product')
      ? `：${link('域清单', 'product/manifest.json')} · ${link('安装清单与验签', 'product/home.json')} · ${link('发行说明', 'product/release-notes.md')} · ${link('受信任路由与门户边界', 'product/integration-boundary.json')} · ${link('桌面中英导航', 'product/navigation.json')} · ${link('产品说明', 'PRODUCT.md')} · ${link('官网与业务交界', 'WEB.md')}`
      : inheritedNote('product')
  }
3. **开发者工具链、技术事实与示例（\`developer/\`）**${
    hasDomain('developer')
      ? `：${link('域清单', 'developer/manifest.json')} · ${link('npm 工具链版本', 'developer/toolchain.json')} · ${link('能力契约与模型目录', 'developer/models.json')} · ${link('Docs 工程依据与变更主题', 'developer/docs-basis.json')} · ${link('官方示例与片段锚点', 'developer/examples-manifest.json')} · ${link('清单契约 v2', 'developer/manifest-v2.json')} · ${link(tools.tested ? '生命周期 Skill（已核对 npm 包）' : '生命周期 Skill（工作区）', 'developer/skills/nimi-app-lifecycle/SKILL.md')} · ${link('开发说明', 'DEVELOP.md')}`
      : inheritedNote('developer')
  }
4. **生态、目录与运营事实（\`ecosystem/\`）**${
    hasDomain('ecosystem')
      ? `：${link('域清单', 'ecosystem/manifest.json')} · ${link('可用性索引', 'ecosystem/app-index.json')} · ${link(s.offline ? '离线占位（未采集目录）' : 'Storefront v2 目录与 Web 探针', 'ecosystem/apps.json')}${s.offline ? '' : ' · ' + link('主仓未匹配目录的项目与示例', 'ecosystem/other-projects.json')}`
      : inheritedNote('ecosystem')
  }

**完整性与变更对照**：${link('复核指南', 'REVIEW.md')} · ${link('独立校验脚本', 'verify.mjs')} · ${link('快照元数据', 'snapshot.json')} · ${link('全文件 SHA-256 清单', 'inventory.json')} · ${link('增量变更与撤回候选', 'changes.json')} · ${link('工程刷新指南', 'REFRESH.md')}。${
    delta.previous ? `对比上一快照 \`${delta.previous}\`。` : '当前交接目录首份快照。'
  }

## 消费与校验

在快照根目录执行 \`node verify.mjs\` 校验全部文件摘要，并按所选域核对 Philosophy 双语章节锚点和已采集的产品签名清单。${s.offline ? '离线快照没有可比对的远端记录。' : '可运行 \`node verify.mjs --live\` 复核已采集的远端记录。'}${
    docsBasis
      ? `工程文档依据覆盖 **${docsBasis.summary.topics}** 个主题（**${docsBasis.summary.mappedTopics}** 个显式绑定权威规则）。${docsBasis.compared ? `提交差异涉及 **${docsBasis.summary.impactedTopicCount}** 个待复核主题。` : '没有可比较的开发者基线，请复核全部主题。'}`
      : ''
  }

${
  hasDomain('developer') && tools
    ? `## npm 工具链基线\n\n${tools.items
        .map((t) => `- \`${t.name}\` · target \`${t.target}\` · released \`${t.released?.version || '—'}\` · latest \`${t.tags?.latest || '—'}\` · ${t.status}`)
        .join('\n')}`
    : ''
}

${
  hasDomain('ecosystem') && index.length
    ? `## 应用目录逐项快照\n\n${index.length} 个目录条目，${
        index.filter((p) => Object.keys(p.desktop || {}).length).length
      } 个提供 PC 目标，${web.length} 个有 Web 入口，${
        web.filter((a) => a.mode === 'pc-app-tunnel').length
      } 个使用 PC 隧道。\n\n| 应用标识 | PC 版本 | Web 版本 | 载体 / 声明 | 匿名实测 |\n| --- | --- | --- | --- | --- |\n${index
        .map(
          (a) =>
            '| [' +
            a.slug +
            '](' +
            a.page +
            ') | ' +
            ([...new Set(Object.values(a.desktop || {}).map((v) => v.version))].join(', ') || '—') +
            ' | ' +
            (a.web || '—') +
            ' | ' +
            [a.mode, a.access].filter(Boolean).join(' / ') +
            ' | ' +
            action(a) +
            ' |',
        )
        .join('\n')}`
    : ''
}
`;
}
