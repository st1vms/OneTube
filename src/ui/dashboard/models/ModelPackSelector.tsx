import React from 'react';
import { useI18n } from '../../../shared/i18n/react';
import type {
  CpuOnlyModelGuidance,
  ModelPackCardState,
  ModelPackDescriptor,
} from '../../../shared/model-catalog';
import type { ModelPackId, ModelStatus } from '../../../shared/types';
import { UiIcon } from '../../shared/Icons';

export interface PackCardEntry {
  pack: ModelPackDescriptor;
  state: ModelPackCardState;
}

interface ModelPackSelectorProps {
  packCardStates: PackCardEntry[];
  hasAnyInstalledPack: boolean;
  cpuGuidance: CpuOnlyModelGuidance;
  buildMode: ModelStatus['buildMode'];
  isDeleting: boolean;
  onSelectAndDownload: (packId: ModelPackId) => Promise<void>;
  onResumeDownload: (packId?: ModelPackId) => Promise<void>;
}

export function ModelPackSelector({
  packCardStates,
  hasAnyInstalledPack,
  cpuGuidance,
  buildMode,
  isDeleting,
  onSelectAndDownload,
  onResumeDownload,
}: ModelPackSelectorProps): React.JSX.Element {
  const { t } = useI18n();

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong>{t('models.chooseModeTitle')}</strong>
        {hasAnyInstalledPack && (
          <span className="muted" style={{ fontSize: 12 }}>
            {t('models.installedSwitchHint')}
          </span>
        )}
      </div>
      {cpuGuidance.showNotice && (
        <div className="banner banner-soft" style={{ fontSize: 12, lineHeight: 1.45 }}>
          <div>
            <strong>{t('models.cpuNoticeLead')}</strong> {t('models.cpuNoticeBody')}
          </div>
        </div>
      )}
      <div className="grid-2">
        {packCardStates.map(({ pack, state: cardState }) => {
          const {
            isSelected,
            isBundled,
            isInstalled,
            isReadyActive,
            isLoadingThis,
            isPausedThis,
            statusBadge,
            statusBadgeClass,
            buttonLabel,
            buttonIcon,
            buttonSpin,
            buttonDisabled,
            installedBadgeTooltip,
          } = cardState;

          return (
            <div
              key={pack.id}
              className="card-soft"
              style={{
                borderColor: isSelected ? 'var(--accent)' : 'var(--border)',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <strong>{t(`modelPack.${pack.id}.title`)}</strong>
                  <span className="badge badge-neutral">~{pack.estimatedDownloadMb} MB</span>
                </div>
                <p className="muted" style={{ fontSize: 12, margin: '6px 0 8px' }}>
                  {t(`modelPack.${pack.id}.summary`)}
                </p>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className="badge badge-highlight">{t(`modelPack.${pack.id}.tag`)}</span>
                  {cpuGuidance.showNotice && pack.id === cpuGuidance.recommendedPackId && (
                    <span className="badge badge-success">{t('models.bestForCpu')}</span>
                  )}
                  {statusBadge && (
                    <span className={`badge ${statusBadgeClass}`}>{statusBadge}</span>
                  )}
                  {isBundled ? (
                    <span className="badge badge-success">{t('models.builtInOffline')}</span>
                  ) : (
                    isInstalled && (
                      <span className="badge badge-success" title={installedBadgeTooltip}>
                        {t('models.installed')}
                      </span>
                    )
                  )}
                </div>
              </div>

              <button
                type="button"
                className={`btn btn-sm ${isReadyActive || isLoadingThis || isDeleting ? '' : 'btn-primary'}`}
                disabled={buttonDisabled}
                onClick={() =>
                  void (isPausedThis
                    ? onResumeDownload(pack.id)
                    : onSelectAndDownload(pack.id))
                }
              >
                <UiIcon name={buttonIcon} size={13} spin={buttonSpin} />
                <span>{buttonLabel}</span>
              </button>
            </div>
          );
        })}
      </div>

      <div
        className="muted"
        style={{
          fontSize: 11.5,
          lineHeight: 1.45,
          paddingTop: 10,
          borderTop: '1px solid var(--border)',
        }}
      >
        {buildMode === 'bundled'
          ? t('models.disclosureBundled')
          : t('models.disclosureCws')}{' '}
        {t('models.disclosureTerms')}
      </div>
    </div>
  );
}
