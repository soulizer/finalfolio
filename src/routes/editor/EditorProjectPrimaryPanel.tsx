import { useT } from '../../i18n';
import { PROJECT_TITLE_LIMIT } from '../../editor/limits';
import { PanelCollapseToggle } from '../../ui/PanelCollapseToggle';
import { ExperimentalBadge } from '../../ui/ExperimentalBadge';

type EditorProjectPrimaryPanelProps = {
  title: string;
  modeTag: string;
  saveActionLabel: string;
  saveDisabled: boolean;
  newDraftDisabled: boolean;
  onTitleChange: (value: string) => void;
  onSaveProject: () => void;
  onStartNewDraft: () => void;
  onOpenGuidedStudio: () => void;
  onOpenAiArrange: () => void;
  onOpenTemplatePacks: () => void;
};

/**
 * The folio's primary controls live at the top of the left rail, next to the
 * sequence they act on. Typography, sharing and project metadata stay in the
 * right-hand project panel.
 */
export function EditorProjectPrimaryPanel({
  title,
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
}: EditorProjectPrimaryPanelProps) {
  const t = useT();

  return (
    <section className="editor-panel editor-panel--project-primary">
      <div className="editor-panel__toolbar">
        <span className="editor-panel__label">{t('Project')}</span>
        <span className="panel-tag">{modeTag}</span>
        <PanelCollapseToggle />
      </div>
      <label className="field">
        <span>{t('Title')}</span>
        <input
          maxLength={PROJECT_TITLE_LIMIT}
          value={title}
          onChange={(event) => onTitleChange(event.target.value)}
        />
      </label>
      <div className="editor-button-grid editor-button-grid--two" role="group" aria-label={t('Save and start')}>
        <button type="button" className="button button--primary button--small" disabled={saveDisabled} onClick={onSaveProject}>
          {saveActionLabel}
        </button>
        <button type="button" className="button button--ghost button--small" disabled={newDraftDisabled} onClick={onStartNewDraft}>
          {t('New draft')}
        </button>
      </div>
      <div className="editor-button-grid editor-button-grid--single" role="group" aria-label={t('Start a folio')}>
        <button type="button" className="button button--ghost button--small" onClick={onOpenGuidedStudio}>
          {t('Start from photos')}
        </button>
        <button
          type="button"
          className="button button--ghost button--small editor-project-action editor-project-action--ai"
          onClick={onOpenAiArrange}
        >
          {t('Lay out with AI')}
        </button>
        <button type="button" className="button button--ghost button--small" onClick={onOpenTemplatePacks}>
          {t('Project templates')}
        </button>
      </div>
      <p className="panel-note editor-project-action__hint">
        <ExperimentalBadge /> {t('Choose photos and let AI build a complete layout.')}
      </p>
    </section>
  );
}
