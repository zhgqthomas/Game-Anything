import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPackage, UsageError } from './runtime.mjs';

const PROTECTED_SEGMENTS = new Set(['scripts', 'server/scripts', '.dycard']);

const COMPLIANCE_RULES = [
  {
    category: '医疗',
    code: 'medical',
    pattern: /急诊|分诊|问诊|诊断|用药|治疗|医美|病患|医院|药理|处方|\btriage\b|\bpharma\b|\bclinical\b|\bpatient\b|\bmedical\b|\bdiagnos/i,
    reason: '涉及医疗/健康干预或问诊类内容，可能触发抖音兴趣卡受限类目拦截',
  },
  {
    category: '金融',
    code: 'finance',
    pattern: /贷款|理财|投资|股票|基金|保险|信用卡|借贷|征信|数字货币|外汇|货币政策|央行|\bmonetary\b|\bstock\b|\binvest\b|\bloan\b|\bcredit\b/i,
    reason: '涉及金融/货币/投资相关主题，需确认不提供金融建议或理财引导',
  },
  {
    category: '法律',
    code: 'legal',
    pattern: /法律咨询|诉讼|法庭|案件分析|辩护|法规解读|\bcourtroom\b|\blawsuit\b|\battorney\b|\blegal\b/i,
    reason: '涉及法律/诉讼类主题，需确认仅为纯娱乐剧情且不提供法律建议',
  },
  {
    category: '棋牌赌博',
    code: 'gambling',
    pattern: /博彩|赌博|押注|筹码|捕鱼|下注|\bcasino\b|\bgambling\b|\bbetting\b|\bpoker\b/i,
    reason: '涉及棋牌/押注词汇，兴趣卡仅允许无筹码兑换的纯益智休闲玩法',
  },
  {
    category: '军事',
    code: 'military',
    pattern: /军事装备|作战推演|征兵|军情分析|\bmilitary\b|\bwarfare\b/i,
    reason: '涉及军事题材，需官方授权或改为非军事主题',
  },
  {
    category: '教育K12',
    code: 'k12',
    pattern: /高考|中考|学科培训|K12|小学辅导|初中辅导|高中辅导/i,
    reason: '涉及学龄前至高中学科培训类内容，可能触发教育K12限制',
  },
  {
    category: '社交',
    code: 'social',
    pattern: /陌生人交友|相亲|婚恋|约会|社交匹配|聊天陪伴/i,
    reason: '涉及陌生人社交/UGC社区场景，兴趣卡暂不支持',
  },
  {
    category: '东方玄学',
    code: 'superstition',
    pattern: /算命|占卜|看相|测八字|风水|辟邪|改运|符咒/i,
    reason: '涉及封建迷信/算命类内容，兴趣卡禁止准入',
  },
];

const ENGINE_SUPPORT = {
  plain: {
    level: 'full',
    opencard: 'Taro View/Text + discrete tap (or <Canvas type="2d"> tap-only)',
    landing: 'Taro <Canvas type="2d"> (src/lib/canvas-game.ts) + Taro UI',
    notes: [],
  },
  realtime: {
    level: 'full',
    opencard: 'Discrete tap preview round (no touchmove/drag in opencard/)',
    landing: 'Full realtime loop via <Canvas type="2d"> + on-screen touch pad (>= 44px)',
    notes: ['Continuous movement/drag is forbidden in opencard/; place realtime controls in landing page src/.'],
  },
  scene: {
    level: 'partial',
    opencard: 'Reuse ga-game.js rules bridge with Taro View/Image/Canvas 2D',
    landing: 'Rebuild Phaser presentation using Taro <Canvas type="2d"> + uploaded sprite URLs',
    notes: ['Phaser relies on browser DOM/Canvas APIs; reuse game/rules.js via ga-game.js and redraw UI in Taro.'],
  },
  '3d': {
    level: 'threejs',
    opencard: 'Tap-only <Canvas type="webgl"> with @open-dy/threejs (no OrbitControls / touchmove)',
    landing: 'Full <Canvas type="webgl"> with @open-dy/threejs (OrbitControls + 4 touch events)',
    notes: [
      'Replace browser three.module.js with @open-dy/threejs installed via interest-card-cli deps add @open-dy/threejs@latest (both root and --target opencard).',
      'Keep <Canvas type="webgl"> mounted on first frame (never behind conditional loading branches).',
    ],
  },
  godot: {
    level: 'rules-only',
    opencard: 'Reuse ga-game.js rules bridge with Taro View/Text/Canvas 2D',
    landing: 'Redraw presentation in Taro Canvas 2D / @open-dy/threejs',
    notes: ['Godot Web WASM exports and web-view/iframe are not supported in Douyin Interest Cards.'],
  },
  unity: {
    level: 'rules-only',
    opencard: 'Reuse ga-game.js rules bridge with Taro View/Text/Canvas 2D',
    landing: 'Redraw presentation in Taro Canvas 2D / @open-dy/threejs',
    notes: ['Unity WebGL WASM exports and web-view/iframe are not supported in Douyin Interest Cards.'],
  },
};

function readJsonIfExists(file) {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function douyinCharLen(text) {
  let len = 0;
  for (const ch of String(text ?? '')) {
    len += ch.charCodeAt(0) > 127 ? 2 : 1;
  }
  return len;
}

function onlyChinese(text) {
  return String(text ?? '').replace(/[^\u4e00-\u9fff]/g, '');
}

function buildSearchTerms(appName, manifest, i18n, knowledge) {
  const cleanName = onlyChinese(appName);
  const rawAliases = [];
  const rawTags = [];

  if (cleanName.length >= 2) {
    if (cleanName.length <= 8) {
      rawAliases.push(`${cleanName}游戏`);
      rawAliases.push(`${cleanName}挑战`);
      rawAliases.push(`趣味${cleanName}`);
    }
    if (cleanName.length >= 4) {
      rawAliases.push(cleanName.slice(0, 4));
    }
    rawTags.push(`玩${cleanName}小游戏`);
    rawTags.push(`挑战${cleanName}关卡`);
    rawTags.push(`体验${cleanName}玩法`);
  }

  for (const rule of knowledge?.rules ?? []) {
    const zh = onlyChinese(rule.title ?? rule.summary ?? rule.claim ?? '');
    if (zh.length >= 2) {
      rawAliases.push(zh.slice(0, 6));
      rawTags.push(`学习${zh.slice(0, 6)}`);
    }
  }

  const fallbackAliases = ['互动科普卡片', '趣味知识挑战', '轻互动小游戏', '益智闯关玩法', '知识互动体验'];
  const fallbackTags = ['体验互动科普玩法', '参与趣味知识闯关', '挑战轻互动小游戏', '学习趣味原理知识', '体验策略闯关游戏'];

  const filterValid = (items, fallbacks, limit) => {
    const out = [];
    const seen = new Set([cleanName]);
    for (const candidate of [...items, ...fallbacks]) {
      const zh = onlyChinese(candidate);
      if (zh.length < 2 || zh.length > 10) continue;
      if (seen.has(zh)) continue;
      seen.add(zh);
      out.push(zh);
      if (out.length >= limit) break;
    }
    return out;
  };

  return {
    searchAlias: filterValid(rawAliases, fallbackAliases, 5),
    searchTag: filterValid(rawTags, fallbackTags, 5),
  };
}

function splitFeedHeader(title) {
  const clean = String(title ?? '').replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '');
  if (clean.length >= 4 && clean.length <= 10) {
    const mid = Math.max(2, Math.min(4, Math.floor(clean.length / 2)));
    return {
      prefix: clean.slice(0, mid),
      suffix: clean.slice(mid, mid + 6),
    };
  }
  if (clean.length > 10) {
    return { prefix: clean.slice(0, 4), suffix: clean.slice(4, 10) };
  }
  return {
    prefix: clean.length >= 2 ? clean.slice(0, 2) : '趣味',
    suffix: clean.length >= 2 ? '互动挑战' : '小游戏',
  };
}

export function analyzeCompliance({ manifest, i18n, knowledge }) {
  const corpus = [
    manifest.id,
    manifest.title,
    manifest.titleZh,
    manifest.tagline,
    manifest.domain,
    manifest.knowledgeGoal,
    manifest.genre,
    i18n?.title,
    i18n?.subtitle,
    i18n?.goal,
    ...(knowledge?.rules ?? []).map((r) => `${r.title ?? ''} ${r.claim ?? ''} ${r.summary ?? ''}`),
  ].filter(Boolean).join('\n');

  const hits = COMPLIANCE_RULES
    .filter((rule) => rule.pattern.test(corpus))
    .map(({ category, code, reason }) => ({ category, code, reason }));

  return {
    riskLevel: hits.length ? 'high' : 'low',
    hits,
  };
}

export function buildBridgeFiles({ manifest, kernelSource, rulesSource, i18n, locale, knowledge, levels, digest }) {
  if (/^export\s/m.test(rulesSource)) {
    throw new UsageError('game/rules.js uses ESM export syntax; convert it to classic window.GAME_RULES before exporting to Douyin Interest Card.');
  }

  const rulesGlobal = manifest.env?.rulesGlobal ?? null;
  const meta = {
    id: manifest.id,
    title: i18n?.title || manifest.titleZh || manifest.title,
    titleEn: manifest.title,
    tagline: i18n?.subtitle || manifest.tagline || '',
    genre: manifest.genre || '',
    engine: manifest.engine || 'plain',
    version: manifest.version || '0.1.0',
    locale,
    digest,
    rulesGlobal,
  };

  const js = `// Auto-generated by \`ga export douyin-card\` from Game-Anything package "${manifest.id}" (${meta.version}).
// Pure deterministic kernel + rules bridge: zero DOM, zero timers, zero global window mutation.

export const GA_META = ${JSON.stringify(meta, null, 2)};

export const GA_I18N = ${JSON.stringify(i18n ?? {}, null, 2)};

export const GA_KNOWLEDGE = ${JSON.stringify(knowledge ?? null, null, 2)};

export const GA_LEVELS = ${JSON.stringify(levels ?? null, null, 2)};

export function t(key, vars) {
  const raw = Object.prototype.hasOwnProperty.call(GA_I18N, key) ? GA_I18N[key] : key;
  if (typeof raw !== 'string') return String(raw ?? key);
  if (!vars) return raw;
  return raw.replace(/\\{(\\w+)\\}/g, (_, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''));
}

function createSandboxExports() {
  const sandboxWindow = {};
  (function (window) {
${kernelSource}
  })(sandboxWindow);
  (function (window) {
${rulesSource}
  })(sandboxWindow);
  const makeKernel = sandboxWindow.GAKernel;
  const rulesGlobal = ${JSON.stringify(rulesGlobal)};
  const rules = (rulesGlobal && sandboxWindow[rulesGlobal]) || sandboxWindow.GAME_RULES || sandboxWindow.Switchyard;
  if (typeof makeKernel !== 'function' || !rules) {
    throw new Error('Failed to initialize Game-Anything rules bridge for "${manifest.id}"');
  }
  return { makeKernel, rules };
}

let cachedExports = null;
function getExports() {
  if (!cachedExports) cachedExports = createSandboxExports();
  return cachedExports;
}

export function createGaSession(seed = 1) {
  const { makeKernel, rules } = getExports();
  const kernel = makeKernel(rules);
  kernel.api.reset(seed);
  return {
    meta: GA_META,
    i18n: GA_I18N,
    knowledge: GA_KNOWLEDGE,
    levels: GA_LEVELS,
    rules,
    t,
    api: kernel.api,
    on: kernel.on,
    reset(nextSeed = seed) {
      kernel.api.reset(nextSeed);
      return kernel.api.state();
    },
    state() {
      return kernel.api.state();
    },
    status() {
      return kernel.api.status();
    },
    legalActions() {
      return kernel.api.legalActions();
    },
    step(action) {
      return kernel.api.step(action);
    },
    progress() {
      return kernel.api.progress();
    },
    snapshot() {
      return kernel.api.snapshot();
    },
    restore(snap) {
      kernel.api.restore(snap);
    },
    phase() {
      return kernel.api.phase();
    },
    actionTags(action) {
      return kernel.api.actionTags(action);
    },
  };
}
`;

  const dts = `export interface GaAction {
  id: string;
  label?: string;
  [key: string]: unknown;
}

export interface GaApi {
  version: number;
  withoutNotifications<T>(run: () => T): T;
  reset(seed?: number): void;
  state(): Record<string, any>;
  status(): 'playing' | 'won' | 'lost' | string;
  legalActions(): GaAction[];
  step(action: string | GaAction): boolean;
  progress(): number;
  snapshot(): Record<string, any>;
  restore(snap: Record<string, any>): void;
  actionTags(action: string | GaAction): string[];
  phase(): string;
}

export interface GaMeta {
  id: string;
  title: string;
  titleEn: string;
  tagline: string;
  genre: string;
  engine: string;
  version: string;
  locale: string;
  digest: string;
  rulesGlobal: string | null;
}

export interface GaSession {
  meta: GaMeta;
  i18n: Record<string, any>;
  knowledge: Record<string, any> | null;
  levels: Record<string, any> | null;
  rules: Record<string, any>;
  t(key: string, vars?: Record<string, unknown>): string;
  api: GaApi;
  on(listener: (event: string, payload?: unknown) => void): void;
  reset(nextSeed?: number): Record<string, any>;
  state(): Record<string, any>;
  status(): 'playing' | 'won' | 'lost' | string;
  legalActions(): GaAction[];
  step(action: string | GaAction): boolean;
  progress(): number;
  snapshot(): Record<string, any>;
  restore(snap: Record<string, any>): void;
  phase(): string;
  actionTags(action: string | GaAction): string[];
}

export declare const GA_META: GaMeta;
export declare const GA_I18N: Record<string, any>;
export declare const GA_KNOWLEDGE: Record<string, any> | null;
export declare const GA_LEVELS: Record<string, any> | null;
export declare function t(key: string, vars?: Record<string, unknown>): string;
export declare function createGaSession(seed?: number): GaSession;
`;

  return { js, dts, meta };
}

function buildServerMetaFile(cardManifest) {
  return `// Auto-generated by \`ga export douyin-card\` for server/src/card-data/.
export const GA_CARD_META = ${JSON.stringify(cardManifest.douyinMetadata, null, 2)} as const;

export const GA_KNOWLEDGE_SUMMARY = ${JSON.stringify(cardManifest.knowledgeSummary, null, 2)} as const;
`;
}

function ensureSafeWrite(rootDir, relPath, contents) {
  const normalized = relPath.split(path.sep).join('/');
  for (const segment of PROTECTED_SEGMENTS) {
    if (normalized === segment || normalized.startsWith(segment + '/')) {
      throw new UsageError(`Refusing to modify protected Douyin Interest Card path: ${normalized}`);
    }
  }
  const dest = path.join(rootDir, relPath);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, contents, 'utf8');
  return dest;
}

export function exportDouyinCard(gameDir, options = {}) {
  if (options.into && options.out) {
    throw new UsageError('Use either --into <card-dir> or --out <dir>, not both.');
  }

  const pkg = loadPackage(gameDir);
  const manifest = pkg.manifest;
  const requestedLocale = options.lang ?? 'zh-CN';

  const kernelPath = pkg.path('game', 'ga-kernel.js');
  const rulesPath = pkg.path('game', 'rules.js');
  if (!existsSync(kernelPath)) throw new UsageError(`Missing required kernel: ${kernelPath}`);
  if (!existsSync(rulesPath)) throw new UsageError(`Missing required rules: ${rulesPath}`);

  const kernelSource = readFileSync(kernelPath, 'utf8');
  const rulesSource = readFileSync(rulesPath, 'utf8');

  const i18nDir = manifest.i18n?.dir ?? 'game/i18n';
  const zhPath = pkg.path(i18nDir, `${requestedLocale}.json`);
  const fallbackLocale = manifest.i18n?.default ?? 'en';
  const fallbackPath = pkg.path(i18nDir, `${fallbackLocale}.json`);
  const hasRequestedLocale = existsSync(zhPath);
  const activeLocale = hasRequestedLocale ? requestedLocale : fallbackLocale;
  const i18n = readJsonIfExists(hasRequestedLocale ? zhPath : fallbackPath) ?? {};
  const knowledge = readJsonIfExists(pkg.path('design', 'knowledge.json'));
  const levels = readJsonIfExists(pkg.path('design', 'levels.json'));

  const digest = createHash('sha256')
    .update(JSON.stringify([manifest.id, manifest.version, kernelSource, rulesSource, i18n]))
    .digest('hex')
    .slice(0, 16);

  const engine = manifest.engine ?? 'plain';
  const engineSupport = ENGINE_SUPPORT[engine] ?? ENGINE_SUPPORT.plain;
  const compliance = analyzeCompliance({ manifest, i18n, knowledge });

  const warnings = [];
  if (!hasRequestedLocale) {
    warnings.push(`Missing locale dictionary ${i18nDir}/${requestedLocale}.json; fell back to "${activeLocale}". Douyin Interest Cards require Chinese UI copy.`);
  }
  for (const hit of compliance.hits) {
    warnings.push(`[Compliance:${hit.category}] ${hit.reason}`);
  }
  for (const note of engineSupport.notes) {
    warnings.push(`[Engine:${engine}] ${note}`);
  }

  const { js, dts, meta } = buildBridgeFiles({
    manifest,
    kernelSource,
    rulesSource,
    i18n,
    locale: activeLocale,
    knowledge,
    levels,
    digest,
  });

  const zhTitle = String(i18n.title || manifest.titleZh || manifest.title || manifest.id).trim();
  const appName = douyinCharLen(zhTitle) >= 4 && douyinCharLen(zhTitle) <= 20
    ? zhTitle
    : `${zhTitle.slice(0, 8)}挑战`;
  const rawSummary = String(i18n.subtitle || i18n.goal || manifest.tagline || manifest.knowledgeGoal || '').trim();
  const summary = douyinCharLen(rawSummary) >= 20
    ? rawSummary.slice(0, 110)
    : `${zhTitle}：${rawSummary || '边玩边学核心原理，点击即可即时体验互动闯关与深度解析。'}`.slice(0, 110);
  const header = splitFeedHeader(zhTitle);
  const { searchAlias, searchTag } = buildSearchTerms(appName, manifest, i18n, knowledge);

  const knowledgeSummary = (knowledge?.rules ?? []).slice(0, 8).map((r) => ({
    id: r.id ?? '',
    title: r.title ?? r.id ?? '',
    summary: r.summary ?? r.claim ?? '',
  }));

  const candidateAssets = [
    { kind: 'keyart-16x9', src: pkg.path('store', 'keyart-16x9.png'), stageName: 'ga-keyart-16x9.png' },
    { kind: 'cover-16x9', src: pkg.path('store', `cover-16x9.${activeLocale}.png`), stageName: 'ga-cover-16x9.png' },
    { kind: 'cover-3x4', src: pkg.path('store', `cover-3x4.${activeLocale}.png`), stageName: 'ga-cover-3x4.png' },
    { kind: 'keyart-3x4', src: pkg.path('store', 'keyart-3x4.png'), stageName: 'ga-keyart-3x4.png' },
  ].filter((item) => existsSync(item.src));

  const cardManifest = {
    version: 1,
    sourceGame: {
      id: manifest.id,
      version: manifest.version,
      root: pkg.root,
      engine,
      locale: activeLocale,
      digest,
    },
    preflight: {
      compliance,
      engineSupport,
      hasZhCN: hasRequestedLocale && requestedLocale === 'zh-CN',
      warnings,
    },
    douyinMetadata: {
      appName,
      summary,
      feedHeader: {
        RecommendReasonPrefix: header.prefix,
        RecommendReasonSuffix: header.suffix,
        PlanName: appName,
      },
      searchAlias,
      searchTag,
      bgmConfigDefault: {
        auto_play: true,
        landing_behavior: 'pause',
        bgm_ducking_volume: 0.2,
      },
    },
    knowledgeSummary,
    stagedAssets: [],
    writtenFiles: [],
  };

  const targetDir = path.resolve(
    options.into
      ? options.into
      : options.out
        ? options.out
        : path.join(process.cwd(), '.ga-tmp', 'douyin-card-export', manifest.id),
  );
  mkdirSync(targetDir, { recursive: true });

  const mode = options.into ? 'into-card-repo' : 'standalone';
  const writtenFiles = [];

  if (mode === 'into-card-repo') {
    const hasOpencard = existsSync(path.join(targetDir, 'opencard', 'src'));
    const hasLanding = existsSync(path.join(targetDir, 'src'));
    const hasServer = existsSync(path.join(targetDir, 'server', 'src'));
    if (!hasOpencard && !hasLanding) {
      throw new UsageError(`Target directory "${targetDir}" does not look like a pulled Douyin Interest Card repo (missing opencard/src and src). Run \`interest-card-cli pull\` first or use --out.`);
    }
    if (hasOpencard) {
      writtenFiles.push(ensureSafeWrite(targetDir, 'opencard/src/lib/ga-game.js', js));
      writtenFiles.push(ensureSafeWrite(targetDir, 'opencard/src/lib/ga-game.d.ts', dts));
    }
    if (hasLanding) {
      writtenFiles.push(ensureSafeWrite(targetDir, 'src/lib/ga-game.js', js));
      writtenFiles.push(ensureSafeWrite(targetDir, 'src/lib/ga-game.d.ts', dts));
    }
    if (hasServer) {
      writtenFiles.push(ensureSafeWrite(targetDir, 'server/src/card-data/ga-meta.ts', buildServerMetaFile(cardManifest)));
    }
  } else {
    writtenFiles.push(ensureSafeWrite(targetDir, 'ga-game.js', js));
    writtenFiles.push(ensureSafeWrite(targetDir, 'ga-game.d.ts', dts));
    writtenFiles.push(ensureSafeWrite(targetDir, 'ga-meta.ts', buildServerMetaFile(cardManifest)));
  }

  const uploadDir = path.join(targetDir, 'upload-assets');
  const keyart16x9 = candidateAssets.find((a) => a.kind === 'keyart-16x9') ?? candidateAssets.find((a) => a.kind === 'cover-16x9');
  if (keyart16x9) {
    mkdirSync(uploadDir, { recursive: true });
    const dest = path.join(uploadDir, keyart16x9.stageName);
    copyFileSync(keyart16x9.src, dest);
    cardManifest.stagedAssets.push({ kind: keyart16x9.kind, file: dest, purpose: '16:9 keyart for CardBackgroundUrl platform upload (delete upload-assets/ after upload)' });
  }

  cardManifest.writtenFiles = writtenFiles;
  const manifestPath = ensureSafeWrite(targetDir, 'douyin-card-manifest.json', JSON.stringify(cardManifest, null, 2) + '\n');
  writtenFiles.push(manifestPath);

  return {
    ok: true,
    mode,
    targetDir,
    manifestPath,
    meta,
    preflight: cardManifest.preflight,
    douyinMetadata: cardManifest.douyinMetadata,
    stagedAssets: cardManifest.stagedAssets,
    writtenFiles,
  };
}

export function formatExportReport(report) {
  const lines = [
    `✓ Exported "${report.meta.id}" (${report.meta.title}) → ${report.targetDir} [${report.mode}]`,
    `  Engine: ${report.meta.engine} (${report.preflight.engineSupport.level})`,
    `  Compliance risk: ${report.preflight.compliance.riskLevel}`,
    `  Feed title candidate: ${report.douyinMetadata.feedHeader.RecommendReasonPrefix} + ${report.douyinMetadata.feedHeader.RecommendReasonSuffix}`,
    `  Files written (${report.writtenFiles.length}):`,
    ...report.writtenFiles.map((f) => `    - ${f}`),
  ];
  if (report.stagedAssets.length) {
    lines.push(`  Staged upload assets (${report.stagedAssets.length}):`);
    for (const a of report.stagedAssets) lines.push(`    - ${a.file} (${a.purpose})`);
  }
  if (report.preflight.warnings.length) {
    lines.push('  Warnings:');
    for (const w of report.preflight.warnings) lines.push(`    ! ${w}`);
  }
  return lines.join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { readCommand } = await import('./command-meta.mjs');
  try {
    const parsed = readCommand(['export', 'douyin-card', ...process.argv.slice(2)]);
    if (parsed.help) {
      console.log(parsed.help);
      process.exit(0);
    }
    const { args } = parsed;
    const gameDir = args._[2];
    const report = exportDouyinCard(gameDir, args);
    console.log(args.json ? JSON.stringify(report, null, 2) : formatExportReport(report));
    process.exit(report.ok ? 0 : 1);
  } catch (error) {
    console.error(error instanceof UsageError ? `ga: ${error.message}` : error);
    process.exit(2);
  }
}
