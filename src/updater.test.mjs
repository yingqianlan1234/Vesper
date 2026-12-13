import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FALLBACK_APP_VERSION,
  DEFAULT_UPDATER_CONFIG,
  parseSemver,
  compareSemver,
  classifyUpdateKind,
  stripUpdateDirectives,
  parseReleaseNotes,
  validateMirrorPrefix,
  formatBytes,
  shouldAutoPromptUpdate,
  hasUpdateBadge,
  isSwitchableSourceError,
  buildUpdateSummary,
  normalizeUpdateChannel,
  formatUpdateChannelLabel,
  isPrereleaseVersion,
  getSkippedVersionForChannel,
} from './updater.js';

test('parseSemver 与 compareSemver 正确解析并比较版本号', () => {
  assert.deepEqual(parseSemver('v1.2.3-beta.1'), {
    major: 1,
    minor: 2,
    patch: 3,
    normalized: '1.2.3-beta.1',
  });
  assert.equal(parseSemver('invalid'), null);
  assert.equal(parseSemver('1.2'), null);
  assert.equal(compareSemver('1.2.0', '1.1.9'), 1);
  assert.equal(compareSemver('v1.1.0', '1.1.0'), 0);
  assert.equal(compareSemver('1.1.0', '2.0.0'), -1);
});

test('classifyUpdateKind 按显式标记优先与语义化版本分流', () => {
  assert.equal(classifyUpdateKind('1.1.0', '1.1.1', ''), 'patch');
  assert.equal(classifyUpdateKind('1.1.0', '1.2.0', ''), 'feature');
  assert.equal(classifyUpdateKind('1.1.0', '2.0.0', ''), 'feature');
  assert.equal(classifyUpdateKind('1.1.0', '1.1.1', '[feature]\n支持在线更新'), 'feature');
  assert.equal(classifyUpdateKind('1.1.0', '1.2.0', '[PATCH] 静默发布'), 'patch');
  assert.equal(classifyUpdateKind('1.1.0', '1.2.0', '[silent] 仅后台优化'), 'patch');
});

test('parseReleaseNotes 剥离控制标签并输出纯文本结构', () => {
  const raw = '[feature]\n## 更新亮点\n- 支持双更新源切换\n* 支持后台下载 [patch]\n纯文本说明';
  assert.equal(
    stripUpdateDirectives(raw),
    '## 更新亮点\n- 支持双更新源切换\n* 支持后台下载 \n纯文本说明'
  );
  assert.deepEqual(parseReleaseNotes(raw), [
    { type: 'heading', text: '更新亮点' },
    { type: 'item', text: '支持双更新源切换' },
    { type: 'item', text: '支持后台下载' },
    { type: 'text', text: '纯文本说明' },
  ]);
});

test('validateMirrorPrefix 严格校验自定义镜像前缀', () => {
  assert.deepEqual(validateMirrorPrefix('  '), { valid: true, normalized: '', error: '' });
  assert.deepEqual(validateMirrorPrefix('https://mirror.example.com'), {
    valid: true,
    normalized: 'https://mirror.example.com/',
    error: '',
  });
  assert.deepEqual(validateMirrorPrefix('https://mirror.example.com/proxy?url={url}'), {
    valid: true,
    normalized: 'https://mirror.example.com/proxy?url={url}',
    error: '',
  });
  for (const bad of [
    'http://insecure.example.com/',
    'https://user:pass@mirror.example.com/',
    'https://mirror.example.com/ has space',
    `https://mirror.example.com/${'a'.repeat(250)}`,
  ]) {
    assert.equal(validateMirrorPrefix(bad).valid, false, bad);
  }
});

test('shouldAutoPromptUpdate 与 hasUpdateBadge 遵守 Patch 静默与 Feature 单次提醒', () => {
  const patchResult = { status: 'available', currentVersion: '1.1.0', version: '1.1.1', updateKind: 'patch' };
  const featureResult = { status: 'available', currentVersion: '1.1.0', version: '1.2.0', updateKind: 'feature' };

  assert.equal(
    shouldAutoPromptUpdate({ checkResult: patchResult, config: DEFAULT_UPDATER_CONFIG, dismissedVersions: new Set() }),
    false
  );
  assert.equal(
    shouldAutoPromptUpdate({ checkResult: featureResult, config: DEFAULT_UPDATER_CONFIG, dismissedVersions: new Set() }),
    true
  );
  const macConfig = { ...DEFAULT_UPDATER_CONFIG, promptForAllUpdates: true };
  assert.equal(shouldAutoPromptUpdate({ checkResult: patchResult, config: macConfig }), true);
  assert.equal(shouldAutoPromptUpdate({
    checkResult: patchResult,
    config: { ...macConfig, skippedVersion: patchResult.version },
  }), false);
  assert.equal(shouldAutoPromptUpdate({
    checkResult: patchResult,
    config: macConfig,
    dismissedVersions: new Set([patchResult.version]),
  }), false);
  assert.equal(
    shouldAutoPromptUpdate({
      checkResult: featureResult,
      config: { ...DEFAULT_UPDATER_CONFIG, skippedVersion: '1.2.0' },
      dismissedVersions: new Set(),
    }),
    false
  );
  assert.equal(
    shouldAutoPromptUpdate({
      checkResult: featureResult,
      config: DEFAULT_UPDATER_CONFIG,
      dismissedVersions: new Set(['1.2.0']),
    }),
    false
  );

  assert.equal(
    hasUpdateBadge({ updateState: { phase: 'available', info: patchResult }, config: DEFAULT_UPDATER_CONFIG }),
    true
  );
  assert.equal(
    hasUpdateBadge({
      updateState: { phase: 'available', info: patchResult },
      config: { ...DEFAULT_UPDATER_CONFIG, skippedVersion: '1.1.1' },
    }),
    false
  );
  assert.equal(
    hasUpdateBadge({
      updateState: { phase: 'ready', info: featureResult },
      config: { ...DEFAULT_UPDATER_CONFIG, skippedVersion: '1.2.0' },
    }),
    true
  );
});

test('formatBytes、isSwitchableSourceError 与 buildUpdateSummary 输出一致', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(6 * 1024 * 1024), '6.0 MB');
  assert.equal(isSwitchableSourceError('network'), true);
  assert.equal(isSwitchableSourceError('unconfigured'), false);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(FALLBACK_APP_VERSION, pkg.version);
  assert.equal(DEFAULT_UPDATER_CONFIG.currentVersion, pkg.version);
  assert.deepEqual(
    buildUpdateSummary({
      updateConfig: { ...DEFAULT_UPDATER_CONFIG, currentVersion: '1.1.0' },
      updateState: { phase: 'downloading', progress: { percent: 47.6 } },
    }),
    {
      currentVersion: '1.1.0',
      badgeText: '下载中 48%',
      badgeTone: 'accent',
      hint: '正在下载更新 48%',
    }
  );
  assert.equal(
    buildUpdateSummary({
      updateConfig: null,
      updateState: { phase: 'idle' },
    }).currentVersion,
    pkg.version
  );
});

test('双更新通道辅助函数与通道隔离跳过/提醒逻辑正确', () => {
  assert.equal(normalizeUpdateChannel('beta'), 'beta');
  assert.equal(normalizeUpdateChannel('stable'), 'stable');
  assert.equal(normalizeUpdateChannel('unknown'), 'stable');
  assert.equal(formatUpdateChannelLabel('beta'), '预览版');
  assert.equal(formatUpdateChannelLabel('stable'), '正式版');
  assert.equal(isPrereleaseVersion('1.6.3-pre.1'), true);
  assert.equal(isPrereleaseVersion('v1.6.3-beta.2+build1'), true);
  assert.equal(isPrereleaseVersion('1.6.2+build1'), false);
  assert.equal(isPrereleaseVersion('1.6.2'), false);

  const betaConfig = {
    ...DEFAULT_UPDATER_CONFIG,
    channel: 'beta',
    skippedVersion: '1.6.3-pre.1',
    skippedVersions: { stable: '1.6.2', beta: '1.6.3-pre.1' },
  };
  assert.equal(getSkippedVersionForChannel(betaConfig, 'stable'), '1.6.2');
  assert.equal(getSkippedVersionForChannel(betaConfig, 'beta'), '1.6.3-pre.1');

  const betaFeature = {
    status: 'available',
    channel: 'beta',
    currentVersion: '1.6.2',
    version: '1.7.0-pre.1',
    updateKind: 'feature',
  };
  assert.equal(
    shouldAutoPromptUpdate({
      checkResult: betaFeature,
      config: betaConfig,
      dismissedVersions: new Set(['stable:1.7.0-pre.1']),
    }),
    true
  );
  assert.equal(
    shouldAutoPromptUpdate({
      checkResult: betaFeature,
      config: betaConfig,
      dismissedVersions: new Set(['beta:1.7.0-pre.1']),
    }),
    false
  );
  assert.equal(
    shouldAutoPromptUpdate({
      checkResult: { ...betaFeature, channel: 'stable' },
      config: betaConfig,
      dismissedVersions: new Set(),
    }),
    false
  );
  assert.equal(
    hasUpdateBadge({
      updateState: { phase: 'available', info: { ...betaFeature, version: '1.6.3-pre.1' } },
      config: betaConfig,
    }),
    false
  );
});
