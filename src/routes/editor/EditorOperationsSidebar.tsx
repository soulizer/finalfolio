import { ReactNode, useEffect, useRef, useState } from 'react';
import { useLocale, useT } from '../../i18n';
import { DEFAULT_PROJECT_FONTS, FONT_OPTIONS, getFontOption, normalizeProjectFonts } from '../../editor/fonts';
import type { UserSession } from '../../editor/api';
import { getUserPrimaryIdentity } from '../../editor/identity';
import {
  PROJECT_FRAME_RADIUS_DEFAULT,
  PROJECT_FRAME_RADIUS_MAX,
  PROJECT_FRAME_RADIUS_MIN,
  PROJECT_ISSUE_LIMIT,
  PROJECT_SUBTITLE_LIMIT,
} from '../../editor/limits';
import type { ProjectRecord, ProjectState, UserTemplateKind } from '../../editor/types';
import { PanelCollapseToggle } from '../../ui/PanelCollapseToggle';

type ProjectActionBusy = 'duplicate' | 'archive' | 'unarchive' | null;

type EditorOperationsSidebarProps = {
  /** The project card from the old left rail, rendered at the top here. */
  topSlot?: ReactNode;
  /** Share controls sit with export, not in a separate corner. */
  shareSlot?: ReactNode;
  archiveActionLabel: string;
  authReady: boolean;
  exportActionBusy: boolean;
  exportActionLabel: string;
  guestUploadTransferBusy: boolean;
  hasGuestUploadAssets: boolean;
  libraryBusy: boolean;
  onArchiveToggle: () => void;
  onCloseTemplateComposer: () => void;
  onDuplicateProject: () => void;
  onOpenAccountPage: () => void;
  onOpenAdminPage: () => void;
  onSaveCurrentProjectAsTemplate: () => void;
  onTemplatePreserveCopyChange: (value: boolean) => void;
  onTemplateSaveDescriptionChange: (value: string) => void;
  onTemplateSaveKindChange: (kind: UserTemplateKind) => void;
  onTemplateSaveNameChange: (value: string) => void;
  onToggleExportCenter: () => void;
  onToggleTemplateComposer: () => void;
  project: ProjectState;
  projectActionBusy: ProjectActionBusy;
  projectModeTag: string;
  projectMutationLocked: boolean;
  projectRecord: ProjectRecord | null;
  onReloadLatest: () => void;
  saveConflict: string | null;
  selectedPagePositionLabel: string;
  sequenceLabel: string;
  session: UserSession | null;
  statusText: string;
  templateComposerOpen: boolean;
  templatePreserveCopy: boolean;
  templateSaveActionLabel: string;
  templateSaveBusy: boolean;
  templateSaveDescription: string;
  templateSaveKind: UserTemplateKind;
  templateSaveName: string;
  updateFrameRadius: (value: number) => void;
  updateProject: (updater: (current: ProjectState) => ProjectState) => void;
};

export function EditorOperationsSidebar({
  topSlot,
  shareSlot,
  archiveActionLabel,
  authReady,
  exportActionBusy,
  exportActionLabel,
  guestUploadTransferBusy,
  hasGuestUploadAssets,
  libraryBusy,
  onArchiveToggle,
  onCloseTemplateComposer,
  onDuplicateProject,
  onOpenAccountPage,
  onOpenAdminPage,
  onSaveCurrentProjectAsTemplate,
  onTemplatePreserveCopyChange,
  onTemplateSaveDescriptionChange,
  onTemplateSaveKindChange,
  onTemplateSaveNameChange,
  onToggleExportCenter,
  onToggleTemplateComposer,
  project,
  projectActionBusy,
  projectModeTag,
  projectMutationLocked,
  projectRecord,
  onReloadLatest,
  saveConflict,
  selectedPagePositionLabel,
  sequenceLabel,
  session,
  statusText,
  templateComposerOpen,
  templatePreserveCopy,
  templateSaveActionLabel,
  templateSaveBusy,
  templateSaveDescription,
  templateSaveKind,
  templateSaveName,
  updateFrameRadius,
  updateProject,
}: EditorOperationsSidebarProps) {
  const t = useT();
  const { locale } = useLocale();
  const fontOptions = locale === 'zh' ? FONT_OPTIONS.filter((font) => font.chinese) : FONT_OPTIONS;
  const [loadingFontRole, setLoadingFontRole] = useState<string | null>(null);
  const templateComposerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!templateComposerOpen) {
      return undefined;
    }
    const frame = window.requestAnimationFrame(() => {
      templateComposerRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [templateComposerOpen]);

  async function ensureFontReady(role: string, fontId: string) {
    if (typeof document === 'undefined' || !('fonts' in document)) {
      return;
    }
    const family = getFontOption(fontId).stack.split(',')[0]?.trim();
    if (!family || family.startsWith('var(')) {
      return;
    }
    if (document.fonts.check(`16px ${family}`)) {
      return;
    }
    setLoadingFontRole(role);
    try {
      await document.fonts.load(`16px ${family}`);
    } catch {
      // A missing font falls back to the next family in the stack.
    } finally {
      setLoadingFontRole((current) => (current === role ? null : current));
    }
  }

  const frameRadiusRoundThreshold = Math.max(PROJECT_FRAME_RADIUS_DEFAULT + 10, PROJECT_FRAME_RADIUS_MAX - 12);
  const frameRadiusLabel =
    project.frameRadius <= 2 ? t('Sharp') : project.frameRadius >= frameRadiusRoundThreshold ? t('Round') : `${project.frameRadius}px`;

  return (
    <aside className="editor-sidebar editor-sidebar--operations">
      {topSlot}
      <section className="editor-panel editor-panel--project-actions">
        <div className="editor-panel__toolbar">
          <span className="editor-panel__label">{t('Style and output')}</span>
                <PanelCollapseToggle />
        </div>
        <div className="editor-font-fields" role="group" aria-label={t('Typography')}>
          <span className="editor-stack-field__label">{t('Typography')}</span>
          {(['title', 'deck', 'caption', 'body'] as const).map((role) => (
            <label className="field" key={role}>
              <span>
                {t(
                  role === 'title'
                    ? 'Title font'
                    : role === 'deck'
                      ? 'Deck font'
                      : role === 'caption'
                        ? 'Caption font'
                        : 'Body font',
                )}
              </span>
              <select
                value={normalizeProjectFonts(project.fonts)[role] ?? DEFAULT_PROJECT_FONTS[role]}
                onChange={(event) => {
                  void ensureFontReady(role, event.target.value);
                  updateProject((current) => ({
                    ...current,
                    fonts: { ...normalizeProjectFonts(current.fonts), [role]: event.target.value },
                  }));
                }}
              >
                {fontOptions.map((font) => (
                  <option key={font.id} value={font.id}>
                    {locale === 'zh' ? font.label : font.englishLabel}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        {loadingFontRole ? (
          <p className="panel-note editor-font-loading" role="status">
            {t('Loading font…')}
          </p>
        ) : null}
        <p className="panel-note panel-note--status">{t(statusText)}</p>
        {saveConflict ? (
          <div className="editor-conflict-notice" role="alert">
            <p>{saveConflict}</p>
            <button type="button" className="button button--primary button--small" onClick={onReloadLatest}>
              {t('Reload latest')}</button>
          </div>
        ) : null}
        <div className="editor-project-action-rows" role="group" aria-label={t('Project actions')}>
          <div className="editor-button-grid editor-button-grid--single" role="group" aria-label={t('Export')}>
            <button
              type="button"
              className="button button--primary button--small"
              disabled={libraryBusy || exportActionBusy}
              onClick={onToggleExportCenter}
              aria-expanded={exportActionLabel === t('Close export')}
            >
              {exportActionLabel}
            </button>
          </div>
        </div>
        {shareSlot ? <div className="editor-panel__section editor-output-share">{shareSlot}</div> : null}

        <div className="editor-button-grid editor-button-grid--two" role="group" aria-label={t('Project tools')}>
          <button
            type="button"
            className="button button--ghost button--small"
            disabled={!projectRecord || Boolean(projectActionBusy) || !session}
            title={!projectRecord ? t('Save this folio first to duplicate it.') : undefined}
            onClick={onDuplicateProject}
          >
            {projectActionBusy === 'duplicate' ? t('Duplicating…') : t('Duplicate')}
          </button>
          <button
            type="button"
            className="button button--ghost button--small"
            disabled={!projectRecord || Boolean(projectActionBusy) || projectMutationLocked}
            title={!projectRecord ? t('Save this folio first to archive it.') : undefined}
            onClick={onArchiveToggle}
          >
            {archiveActionLabel}
          </button>
        </div>
        <div className="editor-project-secondary" role="group" aria-label={t('Templates')}>
          <button
            type="button"
            className="button button--ghost button--micro"
            disabled={!session || templateSaveBusy}
            title={!session ? t('Sign in to save templates.') : undefined}
            onClick={onToggleTemplateComposer}
            aria-expanded={templateComposerOpen}
          >
            {t('Save template')}
          </button>
        </div>

        {templateComposerOpen ? (
          <section ref={templateComposerRef} className="editor-panel__section">
            <div className="editor-panel__toolbar">
              <span className="editor-panel__label">{t('Template')}</span>
              <span className="panel-tag">{templateSaveKind === 'page' ? t('Page template') : t('Project template')}</span>
            </div>
            <p className="panel-note">
              {t('Save the current page or the whole folio as a reusable template. Page templates change one page at a time; project templates keep the full sequence.')}</p>
            <div className="template-grid template-grid--compact">
              <button
                type="button"
                className={`template-card ${templateSaveKind === 'page' ? 'is-active' : ''}`}
                onClick={() => onTemplateSaveKindChange('page')}
              >
                <span>{t('Page template')}</span>
                <strong>{selectedPagePositionLabel}</strong>
                <small>{t('Save the selected page layout, theme, and optional copy.')}</small>
              </button>
              <button
                type="button"
                className={`template-card ${templateSaveKind === 'project' ? 'is-active' : ''}`}
                onClick={() => onTemplateSaveKindChange('project')}
              >
                <span>{t('Project template')}</span>
                <strong>{sequenceLabel}</strong>
                <small>{t('Save the current page order and reusable folio structure.')}</small>
              </button>
            </div>
            <label className="field">
              <span>{t('Template name')}</span>
              <input value={templateSaveName} onChange={(event) => onTemplateSaveNameChange(event.target.value)} />
            </label>
            <label className="field">
              <span>{t('Description')}</span>
              <textarea rows={3} value={templateSaveDescription} onChange={(event) => onTemplateSaveDescriptionChange(event.target.value)} />
            </label>
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={templatePreserveCopy}
                onChange={(event) => onTemplatePreserveCopyChange(event.target.checked)}
              />
              <span>{t('Preserve the current folio title and page copy inside the template.')}</span>
            </label>
            <div className="editor-panel__actions editor-panel__actions--tight">
              <button
                type="button"
                className="button button--primary button--small"
                disabled={!session || templateSaveBusy}
                onClick={onSaveCurrentProjectAsTemplate}
              >
                {templateSaveActionLabel}
              </button>
              <button type="button" className="button button--ghost button--small" onClick={onCloseTemplateComposer}>
                {t('Cancel')}</button>
            </div>
          </section>
        ) : null}

        <div className="editor-style-group">
          <span className="editor-stack-field__label">{t('Image corners')}</span>
            <div className="segmented-control segmented-control--three" role="group" aria-label={t('Image corner presets')}>
              <button type="button" className={project.frameRadius <= 2 ? 'is-active' : ''} onClick={() => updateFrameRadius(0)}>
                {t('Sharp')}</button>
              <button
                type="button"
                className={project.frameRadius > 2 && project.frameRadius < frameRadiusRoundThreshold ? 'is-active' : ''}
                onClick={() => updateFrameRadius(PROJECT_FRAME_RADIUS_DEFAULT)}
              >
                {t('Soft')}</button>
              <button
                type="button"
                className={project.frameRadius >= frameRadiusRoundThreshold ? 'is-active' : ''}
                onClick={() => updateFrameRadius(PROJECT_FRAME_RADIUS_MAX)}
              >
                {t('Round')}</button>
            </div>
            <label className="field field--range">
              <span>{t('Corner radius')}</span>
              <input
                type="range"
                min={PROJECT_FRAME_RADIUS_MIN}
                max={PROJECT_FRAME_RADIUS_MAX}
                step="1"
                value={project.frameRadius}
                onChange={(event) => updateFrameRadius(Number(event.target.value))}
              />
            </label>
        </div>
      </section>
      <section className="editor-panel editor-panel--account">
        <div className="editor-panel__toolbar">
          <span className="editor-panel__label">{t('Account')}</span>
          <span className="panel-tag">{authReady ? (session ? t(session.role) : t('Guest')) : t('Session')}</span>
                <PanelCollapseToggle />
        </div>
        <p className="editor-panel__value">
          {authReady ? (session ? getUserPrimaryIdentity(session) : t('Sign in required')) : t('Account')}
        </p>
        <p className="panel-note">
          {!authReady
            ? t('Keeping the current workspace warm while the shared session finishes loading.')
            : session
              ? hasGuestUploadAssets
                ? guestUploadTransferBusy
                  ? t('Recovered local photos are being attached to this account now. Saving will unlock as soon as that finishes.')
                  : t('This account can save links and keep uploads. Recovered local photos below stay visible and will be attached to this account before saving.')
                : t('Your photos, project links and deletion records stay with this account.')
              : t('Guest mode can stage uploads locally on this device and export, but saved or shareable links still require sign-in.')}
        </p>
        <div className="editor-panel__actions editor-panel__actions--tight">
          <button type="button" className="button button--ghost button--small" onClick={onOpenAccountPage}>
            {session ? t('My Account') : t('Sign in')}
          </button>
          {session?.role === 'admin' ? (
            <button type="button" className="button button--ghost button--small" onClick={onOpenAdminPage}>
              {t('Open admin')}</button>
          ) : null}
        </div>
      </section>

    </aside>
  );
}
