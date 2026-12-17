import { useT } from '../../i18n';
import { ExperimentalBadge } from '../../ui/ExperimentalBadge';
import { PROJECT_ISSUE_LIMIT, PROJECT_SUBTITLE_LIMIT, PROJECT_TITLE_LIMIT } from '../../editor/limits';
import { PanelCollapseToggle } from '../../ui/PanelCollapseToggle';

type EditorProjectPrimaryPanelProps = {
  title: string;
  hasContent: boolean;
  subtitle: string;
  issue: string;
  onSubtitleChange: (value: string) => void;
  onIssueChange: (value: string) => void;
  modeTag: string;
  saveActionLabel: string;
  saveDisabled: boolean;
  newDraftDisabled: boolean;
  onTitleChange: (value: string) => void;
  onSaveProject: () => void;
  onStartNewDraft: () => void;
  onOpenGuidedStudio: () => Promise<void>;
  onOpenAiArrange: () => void;
  onOpenTemplatePacks: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
};

/**
 * The folio's primary controls live at the top of the left rail, next to the
 * sequence they act on. Typography, sharing and project metadata stay in the
 * right-hand project panel.
 */
export function EditorProjectPrimaryPanel({
  title,
  hasContent,
  subtitle,
  issue,
  onSubtitleChange,
  onIssueChange,
  modeTag,
  saveActionLabel,
  saveDisabled,
  newDraftDisabled,
  onTitleChange,
  onSaveProject,
  onStartNewDraft,
  onOpenGuidedStudio,
  onOpenAiArrange,
  onOpenTemplatePacks,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
}: EditorProjectPrimaryPanelProps) {
  const t = useT();

  return (
    <section className="editor-panel editor-panel--project-primary">
      <div className="editor-panel__toolbar">
        <span className="editor-panel__label">{t('Project')}</span>
        <span className="panel-tag">{modeTag}</span>
        <PanelCollapseToggle />
      </div>
      <label className="guided-field">
        <span className="guided-field__meta">
          <span className="guided-field__label">{t('Title')}</span>
        </span>
        <input
          className="guided-field__control"
          maxLength={PROJECT_TITLE_LIMIT}
          value={title}
          onChange={(event) => onTitleChange(event.target.value)}
        />
      </label>
      <details className="project-details">
        <summary className="project-details__summary">
          <span>{t('Details')}</span>
          <span className="project-details__hint">{t('Subtitle and folio mark')}</span>
        </summary>
        <div className="project-details__body">
          <label className="guided-field">
            <span className="guided-field__meta">
              <span className="guided-field__label">{t('Subtitle')}</span>
            </span>
            <textarea
              className="guided-field__control"
              rows={2}
              maxLength={PROJECT_SUBTITLE_LIMIT}
              value={subtitle}
              onChange={(event) => onSubtitleChange(event.target.value)}
            />
          </label>
          <label className="guided-field">
            <span className="guided-field__meta">
              <span className="guided-field__label">{t('Folio mark')}</span>
            </span>
            <input
              className="guided-field__control"
              maxLength={PROJECT_ISSUE_LIMIT}
              value={issue}
              onChange={(event) => onIssueChange(event.target.value)}
            />
          </label>
        </div>
      </details>
      <div className="editor-button-grid editor-button-grid--two" role="group" aria-label={t('Save and start')}>
        <button
          type="button"
          className="button button--primary button--small"
          disabled={saveDisabled}
          onClick={onSaveProject}
        >
          {saveActionLabel}
        </button>
        <button
          type="button"
          className="button button--ghost button--small"
          disabled={newDraftDisabled}
          onClick={onStartNewDraft}
        >
          {t('New draft')}
        </button>
      </div>
      <div className="editor-button-grid editor-button-grid--two" role="group" aria-label={t('History')}>
        <button
          type="button"
          className="button button--ghost button--small"
          disabled={!canUndo}
          onClick={onUndo}
          title={t('Undo (Ctrl+Z)')}
        >
          {t('Undo')}
        </button>
        <button
          type="button"
          className="button button--ghost button--small"
          disabled={!canRedo}
          onClick={onRedo}
          title={t('Redo (Ctrl+Shift+Z)')}
        >
          {t('Redo')}
        </button>
      </div>
      <div className="editor-project-start" role="group" aria-label={t('Start a folio')}>
        <div className="editor-button-grid editor-button-grid--two">
          <button
            type="button"
            className="button button--ghost button--small"
            aria-label={hasContent ? t('Guided studio') : t('Start from photos')}
            onClick={onOpenGuidedStudio}
          >
            {hasContent ? t('Guided studio') : t('From photos')}
          </button>
          <div className="editor-project-ai">
            <button
              type="button"
              className="button button--ghost button--small button--ai editor-project-action editor-project-action--ai"
              aria-label={t('Lay out with AI')}
              onClick={onOpenAiArrange}
              title={t('Choose photos and let AI build a complete layout.')}
            >
              {t('AI layout')}
            </button>
            <ExperimentalBadge compact />
          </div>
        </div>
        <button type="button" className="button button--ghost button--small editor-project-templates" onClick={onOpenTemplatePacks}>
          {t('Project templates')}
        </button>
      </div>
    </section>
  );
}
