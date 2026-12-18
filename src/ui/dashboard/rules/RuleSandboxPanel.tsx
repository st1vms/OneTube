import React from 'react';
import { useI18n } from '../../../shared/i18n/react';
import { formatMatchReason } from '../../../shared/match-reason';
import type { TestRuleResultPayload } from '../../../shared/messages';
import { meetsThreshold } from '../../../shared/text-matcher';
import { UiIcon } from '../../shared/Icons';
import {
  formatTimestamp,
  SANDBOX_SOURCE_ICONS,
  type DraftState,
} from './rule-helpers';

export interface RuleSandboxPanelProps {
  draft: DraftState;
  visionAvailable: boolean;
  visionDisabledReason: string | null;
  hasAnyActiveModality: boolean;
  testUrl: string;
  setTestUrl: (next: string) => void;
  testText: string;
  setTestText: (next: string) => void;
  testImageBase64: string | undefined;
  testResult: TestRuleResultPayload | null;
  testing: boolean;
  onSampleImageUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onToggleSource: (
    key: 'text' | 'channel' | 'category' | 'description' | 'visual' | 'captions'
  ) => void;
  onRunTest: () => Promise<void>;
}

export function RuleSandboxPanel({
  draft,
  visionAvailable,
  visionDisabledReason,
  hasAnyActiveModality,
  testUrl,
  setTestUrl,
  testText,
  setTestText,
  testImageBase64,
  testResult,
  testing,
  onSampleImageUpload,
  onToggleSource,
  onRunTest,
}: RuleSandboxPanelProps): React.JSX.Element {
  const { t } = useI18n();
  const trimmedDraftKeywords = draft.keywordsText.trim();
  const draftKeywordPreview =
    trimmedDraftKeywords.length > 64
      ? `${trimmedDraftKeywords.slice(0, 61)}...`
      : trimmedDraftKeywords;

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong>{t('rules.sandbox.title')}</strong>
        <span className="badge badge-neutral">{t('guide.advancedBadge')}</span>
      </div>
      <p className="muted" style={{ margin: 0, fontSize: 12, lineHeight: 1.45 }}>
        {t('rules.sandbox.intro', {
          mode: draft.id ? t('rules.editor.edit') : t('rules.editor.add'),
        })}
      </p>
      <div
        className="banner banner-soft"
        style={{
          flexDirection: 'row',
          alignItems: 'flex-start',
          gap: 8,
          padding: '8px 10px',
          lineHeight: 1.4,
        }}
      >
        <span style={{ flexShrink: 0, display: 'inline-flex', marginTop: 2 }}>
          <UiIcon name="arrow-left-right" size={14} />
        </span>
        {trimmedDraftKeywords ? (
          <span>
            <strong>
              {t('rules.sandbox.bannerTesting', {
                unsaved: draft.id ? '' : t('rules.sandbox.unsaved'),
              })}
            </strong>{' '}
            <code>{draftKeywordPreview}</code> ·{' '}
            {draft.type === 'filter' ? t('action.hide') : t('action.highlight')} ·{' '}
            {Math.round(draft.threshold * 100)}%
          </span>
        ) : (
          <span>
            {t('rules.sandbox.bannerStep1', {
              mode: draft.id ? t('rules.editor.edit') : t('rules.editor.add'),
            })}
          </span>
        )}
      </div>

      <div className="field">
        <label className="field-label">{t('rules.sandbox.urlLabel')}</label>
        <input
          className="input"
          type="url"
          placeholder={t('rules.sandbox.urlPlaceholder')}
          value={testUrl}
          onChange={(e) => setTestUrl(e.target.value)}
        />
        <span className="field-hint">{t('rules.sandbox.urlHint')}</span>
      </div>

      <div className="field">
        <label className="field-label">
          {t('rules.sandbox.manualTextLabel')}{' '}
          {testUrl.trim() ? t('rules.sandbox.manualTextIgnored') : ''}
        </label>
        <textarea
          className="textarea"
          rows={2}
          placeholder={t('rules.sandbox.manualTextPlaceholder')}
          value={testText}
          onChange={(e) => setTestText(e.target.value)}
          disabled={Boolean(testUrl.trim())}
        />
      </div>

      <div className="field">
        <label className="field-label">{t('rules.sandbox.manualImageLabel')}</label>
        <input
          type="file"
          accept="image/*"
          onChange={onSampleImageUpload}
          disabled={Boolean(testUrl.trim())}
        />
      </div>

      <div className="field source-chips-host">
        <label className="field-label">{t('rules.sandbox.activeSourcesLabel')}</label>
        <div
          className="source-chips"
          role="group"
          aria-label={t('rules.sandbox.activeSourcesAria')}
        >
          {(
            [
              ['text', t('source.title.label')],
              ['channel', t('source.channel.label')],
              ['category', t('source.category.label')],
              ['description', t('source.description.label')],
              ['visual', t('source.visual.label')],
              ['captions', t('source.captions.label')],
            ] as const
          ).map(([key, label]) => {
            const isDisabled = key === 'visual' && !visionAvailable;
            const active = !isDisabled && draft.modalities[key];
            const tooltipText = isDisabled
              ? (visionDisabledReason ?? t('vision.disabled.textOnly'))
              : undefined;
            return (
              <span
                key={key}
                className={`source-chip-slot${isDisabled ? ' source-chip-slot--disabled' : ''}`}
                data-tooltip={tooltipText}
              >
                <button
                  type="button"
                  disabled={isDisabled}
                  aria-disabled={isDisabled || undefined}
                  className={`source-chip ${active ? 'source-chip--active' : ''} ${
                    isDisabled ? 'source-chip--disabled' : ''
                  }`}
                  aria-pressed={active}
                  title={tooltipText}
                  onClick={() => {
                    if (isDisabled) return;
                    onToggleSource(key);
                  }}
                >
                  <UiIcon name={SANDBOX_SOURCE_ICONS[key]} size={11} />
                  <span>{label}</span>
                </button>
              </span>
            );
          })}
        </div>
        <span className="field-hint">{t('rules.sandbox.activeSourcesHint')}</span>
      </div>

      <button
        type="button"
        className="btn btn-primary"
        title={
          !trimmedDraftKeywords
            ? t('rules.sandbox.needKeywordsTitle')
            : !hasAnyActiveModality
              ? t('rules.sandbox.needSourceTitle')
              : undefined
        }
        disabled={
          testing ||
          !trimmedDraftKeywords ||
          !hasAnyActiveModality ||
          (!testUrl.trim() && !testText.trim() && !testImageBase64)
        }
        onClick={() => void onRunTest()}
      >
        <UiIcon name={testing ? 'loader' : 'play'} size={14} spin={testing} />
        <span>
          {testing
            ? testUrl.trim()
              ? t('rules.sandbox.testingUrl')
              : t('rules.sandbox.testingLocal')
            : testUrl.trim()
              ? t('rules.sandbox.testUrlBtn')
              : t('rules.sandbox.testDraftBtn')}
        </span>
      </button>
      {trimmedDraftKeywords && !hasAnyActiveModality && (
        <span className="field-hint" style={{ color: 'var(--hide)' }}>
          {t('rules.sandbox.needSourceHint')}
        </span>
      )}
      {!trimmedDraftKeywords && (
        <span className="field-hint">{t('rules.sandbox.needKeywordsHint')}</span>
      )}

      {testResult && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {testResult.error && (
            <div className="banner banner-warn">
              <strong>{t('rules.sandbox.errorPrefix')}</strong> {testResult.error}
            </div>
          )}

          {testResult.videoMeta && (
            <div
              className="card-soft"
              style={{
                display: 'flex',
                gap: 10,
                alignItems: 'center',
                padding: 10,
              }}
            >
              <img
                src={testResult.videoMeta.thumbnailUrl}
                alt={testResult.videoMeta.title}
                style={{
                  width: 96,
                  height: 54,
                  objectFit: 'cover',
                  borderRadius: 6,
                  flexShrink: 0,
                }}
              />
              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontWeight: 600,
                    fontSize: 12,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    display: '-webkit-box',
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: 'vertical',
                  }}
                >
                  {testResult.videoMeta.title}
                </div>
                <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                  {testResult.videoMeta.channelName || t('rules.sandbox.unknownChannel')}
                  {testResult.videoMeta.category
                    ? ` · ${t('rules.sandbox.metaCategory', { category: testResult.videoMeta.category })}`
                    : ''}
                  {testResult.videoMeta.structuredInfo &&
                  testResult.videoMeta.structuredInfo.length > 0
                    ? testResult.videoMeta.structuredInfo
                        .slice(0, 2)
                        .map((info) => {
                          const prefix =
                            info.kind === 'game'
                              ? t('rules.sandbox.metaGame')
                              : info.kind === 'location'
                                ? t('rules.sandbox.metaLocation')
                                : t('rules.sandbox.metaInfo');
                          return ` · ${prefix}: ${info.label}`;
                        })
                        .join('')
                    : ''}
                  {testResult.videoMeta.hasDescription
                    ? ` · ${t('rules.sandbox.metaDescription')}`
                    : ''}
                  {testResult.videoMeta.tagsCount
                    ? ` · ${
                        testResult.videoMeta.tagsCount === 1
                          ? t('rules.sandbox.metaTagOne', { count: 1 })
                          : t('rules.sandbox.metaTagMany', {
                              count: testResult.videoMeta.tagsCount,
                            })
                      }`
                    : ''}
                  {testResult.videoMeta.captionLanguage
                    ? ` · ${t('rules.sandbox.metaCaptions', { lang: testResult.videoMeta.captionLanguage })}`
                    : ''}
                </div>
              </div>
            </div>
          )}

          {!testResult.error && (
            <>
              <div className={`banner ${testResult.match ? 'banner-warn' : 'banner-soft'}`}>
                <strong>
                  {testResult.match
                    ? (() => {
                        const reason = formatMatchReason(testResult.match, t);
                        return `${t('rules.sandbox.triggered', {
                          heading: reason.heading,
                          pct: Math.round(testResult.match.score * 100),
                        })}${reason.detail ? ` · ${reason.detail}` : ''}`;
                      })()
                    : t('rules.sandbox.belowThreshold', {
                        pct: Math.round(draft.threshold * 100),
                      })}
                </strong>
                <span className="muted" style={{ fontSize: 11 }}>
                  {t('rules.sandbox.evaluatedIn', { ms: testResult.inferenceMs })}
                </span>
              </div>

              <div className="grid-2" style={{ gap: 8 }}>
                {(
                  [
                    {
                      label: t('rules.sandbox.row.title'),
                      score: testResult.titleScore,
                      detail: testResult.titleModality ?? t('rules.sandbox.detail.noMatch'),
                      emptyLabel:
                        testResult.titleModality === 'Title unchecked' ||
                        testResult.titleModality === 'Title & Channel unchecked'
                          ? t('rules.sandbox.empty.notActive')
                          : t('rules.sandbox.empty.notProvided'),
                    },
                    {
                      label: t('rules.sandbox.row.channel'),
                      score: testResult.channelScore,
                      detail: testResult.channelModality ?? t('rules.sandbox.detail.noMatch'),
                      emptyLabel:
                        testResult.channelModality === 'Channel Name unchecked' ||
                        testResult.channelModality === 'Title & Channel unchecked'
                          ? t('rules.sandbox.empty.notActive')
                          : t('rules.sandbox.empty.notProvided'),
                    },
                    {
                      label: t('rules.sandbox.row.category'),
                      score: testResult.categoryScore ?? null,
                      detail: testResult.categoryDetail ?? t('rules.sandbox.detail.notAvailable'),
                      emptyLabel:
                        testResult.categoryDetail === 'YouTube Category unchecked'
                          ? t('rules.sandbox.empty.notActive')
                          : t('rules.sandbox.empty.none'),
                    },
                    {
                      label: t('rules.sandbox.row.description'),
                      score: testResult.descriptionScore ?? null,
                      detail:
                        testResult.descriptionDetail ??
                        testResult.descriptionModality ??
                        t('rules.sandbox.detail.notAvailable'),
                      emptyLabel:
                        testResult.descriptionDetail === 'Descriptions & Tags unchecked'
                          ? t('rules.sandbox.empty.notActive')
                          : t('rules.sandbox.empty.none'),
                    },
                    {
                      label: t('rules.sandbox.row.thumbnail'),
                      score: testResult.imageScore,
                      detail:
                        testResult.visionDetail ??
                        (testResult.imageScore !== null
                          ? t('rules.sandbox.detail.siglipVisual')
                          : t('rules.sandbox.detail.visionInactive')),
                      emptyLabel:
                        testResult.visionDetail === 'Thumbnails & Video Frames unchecked'
                          ? t('rules.sandbox.empty.notActive')
                          : testResult.visionDetail?.startsWith('Skipped')
                            ? t('rules.sandbox.empty.skipped')
                            : t('rules.sandbox.empty.notAvailable'),
                    },
                    {
                      label: t('rules.sandbox.row.captions'),
                      score: testResult.captionsScore,
                      detail:
                        testResult.captionsDetail ??
                        (testResult.captionsAvailable && testResult.captionExcerpt
                          ? `${formatTimestamp(testResult.captionTimestampSec)} · "${testResult.captionExcerpt.slice(0, 60)}"`
                          : testResult.captionsAvailable
                            ? t('rules.sandbox.detail.scannedCaptions')
                            : t('rules.sandbox.detail.noCaptionsAvail')),
                      emptyLabel:
                        testResult.videoMeta?.captionsStatus === 'fetch_blocked'
                          ? t('rules.sandbox.empty.blocked')
                          : testResult.videoMeta?.captionsStatus === 'no_tracks'
                            ? t('rules.sandbox.empty.noTracks')
                            : testResult.captionsDetail
                              ? t('rules.sandbox.empty.notActive')
                              : t('rules.sandbox.empty.noCaptions'),
                    },
                  ] as const
                ).map((row) => {
                  const pct = row.score !== null ? Math.round(row.score * 100) : null;
                  const hit = row.score !== null && meetsThreshold(row.score, draft.threshold);
                  return (
                    <div
                      key={row.label}
                      className="card-soft"
                      style={{
                        padding: '8px 10px',
                        borderColor: hit ? 'var(--accent)' : undefined,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        <span style={{ fontSize: 12, fontWeight: 600 }}>{row.label}</span>
                        <span
                          className={`badge ${
                            pct === null
                              ? 'badge-neutral'
                              : hit
                                ? 'badge-hide'
                                : 'badge-neutral'
                          }`}
                        >
                          {pct !== null ? `${pct}%` : row.emptyLabel}
                        </span>
                      </div>
                      <div
                        className="muted"
                        style={{
                          fontSize: 11,
                          marginTop: 4,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={row.detail}
                      >
                        {row.detail}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
