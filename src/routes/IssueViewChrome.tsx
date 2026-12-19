import { countLabel, useT } from '../i18n';
import { useEffect, useRef, useState } from 'react';
import { useModalFocus } from '../ui/useModalFocus';
import { CloseIconButton } from '../ui/CloseIconButton';
import { copyTextToClipboard } from '../ui/clipboard';
import type { UserSession } from '../editor/api';
import type { PublicIssuePayload } from '../editor/types';
import { Link } from 'react-router-dom';

type IssueCurrentView = {
  label: string;
  rangeLabel: string;
  canGoPrev: boolean;
  canGoNext: boolean;
};

type IssueViewReaderChromeProps = {
  currentPage: number;
  currentView: IssueCurrentView;
  fullscreenActive: boolean;
  isTurning: boolean;
  issue: PublicIssuePayload;
  mobilePanelOpen: boolean;
  pageCount: number;
  session: UserSession | null;
  sessionReady: boolean;
  showMobileChrome: boolean;
  onAdvanceToNextPage: () => void;
  onAdvanceToPreviousPage: () => void;
  onCloseMobilePanel: () => void;
  onJumpToPage: (page: number) => void;
  onToggleFullscreen: () => void | Promise<void>;
  onToggleMobilePanel: () => void;
};

type IssueViewSidebarProps = {
  currentPage: number;
  currentView: IssueCurrentView;
  fullscreenActive: boolean;
  isTurning: boolean;
  issue: PublicIssuePayload;
  pageCount: number;
  session: UserSession | null;
  sessionReady: boolean;
  showDesktopSidebar: boolean;
  viewerHint: string;
  onAdvanceToNextPage: () => void;
  onAdvanceToPreviousPage: () => void;
  onJumpToPage: (page: number) => void;
  onToggleFullscreen: () => void | Promise<void>;
};

type IssueViewSharedFolioSectionProps = {
  className?: string;
  issue: PublicIssuePayload;
  pageCount: number;
  session: UserSession | null;
  sessionReady: boolean;
};

function CopyLinkButton({
  shareId,
  className = 'button button--ghost button--small',
}: {
  shareId: string;
  className?: string;
}) {
  const t = useT();
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');

  useEffect(() => {
    if (copyState === 'idle') {
      return;
    }
    const timer = window.setTimeout(() => setCopyState('idle'), 2400);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  async function handleCopy() {
    const url =
      typeof window !== 'undefined' ? `${window.location.origin}/project/${shareId}` : `/project/${shareId}`;
    setCopyState((await copyTextToClipboard(url)) ? 'copied' : 'error');
  }

  return (
    <button
      type="button"
      className={className}
      title={copyState === 'error' ? t('Copy the link from the address bar.') : undefined}
      aria-live="polite"
      onClick={() => void handleCopy()}
    >
      {copyState === 'copied' ? t('Copied') : copyState === 'error' ? t('Copy failed') : t('Copy link')}
    </button>
  );
}

function IssueViewPageJump({
  currentPage,
  pageCount,
  isTurning,
  onJumpToPage,
  variant = 'desktop',
}: {
  currentPage: number;
  pageCount: number;
  isTurning: boolean;
  onJumpToPage: (page: number) => void;
  variant?: 'desktop' | 'mobile';
}) {
  const t = useT();
  if (pageCount <= 1) {
    return null;
  }
  const safePage = Math.min(Math.max(1, Math.round(currentPage)), pageCount);
  return (
    <label className={`issue-view-jump issue-view-jump--${variant}`}>
      <span>{t('Go to page')}</span>
      <select
        value={safePage}
        disabled={isTurning}
        aria-label={t('Go to page')}
        onChange={(event) => onJumpToPage(Number(event.target.value))}
      >
        {Array.from({ length: pageCount }, (_, index) => (
          <option key={index + 1} value={index + 1}>
            {index + 1}
          </option>
        ))}
      </select>
    </label>
  );
}

function IssueViewSharedFolioSection({
  className = 'issue-view-copy',
  issue,
  pageCount,
  session,
  sessionReady,
}: IssueViewSharedFolioSectionProps) {
  const t = useT();
  return (
    <section className={className}>
      <p className="eyebrow">
        {issue.ownerDisplay
          ? t('Shared by %s').replace('%s', issue.ownerDisplay)
          : t('Shared folio')}
      </p>
      <h1>{issue.title}</h1>
      <div className="issue-view-copy__meta">
        <span className="panel-tag">{t('Read only')}</span>
        <span className="panel-tag">{issue.issue || t('Folio')}</span>
        <span className="panel-tag">{countLabel(pageCount, '1 page', '%s pages')}</span>
      </div>
      {issue.subtitle ? <p>{issue.subtitle}</p> : null}
      <div className="issue-view-copy__actions">
        <CopyLinkButton shareId={issue.shareId} />
        <Link to="/" className="button button--ghost button--small">
          {t('Back to FinalFolio')}
        </Link>
        {sessionReady ? (
          session ? (
            <Link to="/editor" className="button button--primary button--small">
              {t('Open editor')}
            </Link>
          ) : (
            <Link to="/editor" className="button button--primary button--small">
              {t('Make my folio')}
            </Link>
          )
        ) : null}
      </div>
    </section>
  );
}

type IssueViewCurrentViewToolsProps = {
  className?: string;
  currentPage: number;
  currentView: IssueCurrentView;
  fullscreenActive: boolean;
  isTurning: boolean;
  pageCount: number;
  viewerHint: string;
  onAdvanceToNextPage: () => void;
  onAdvanceToPreviousPage: () => void;
  onJumpToPage: (page: number) => void;
  onToggleFullscreen: () => void | Promise<void>;
};

function IssueViewCurrentViewTools({
  className = 'issue-view-tools',
  currentPage,
  currentView,
  fullscreenActive,
  isTurning,
  pageCount,
  viewerHint,
  onAdvanceToNextPage,
  onAdvanceToPreviousPage,
  onJumpToPage,
  onToggleFullscreen,
}: IssueViewCurrentViewToolsProps) {
  const t = useT();
  return (
    <section className={className}>
      <div className="issue-view-tools__section">
        <div>
          <p className="eyebrow">{t('Current view')}</p>
          <h2>{currentView.label}</h2>
        </div>
        <p className="issue-view-tools__caption">{currentView.rangeLabel}</p>
      </div>

      <div className="issue-view-tools__section">
        <div className="issue-view-controls">
          <button
            type="button"
            className="button button--ghost issue-view-controls__button issue-view-controls__button--prev"
            disabled={!currentView.canGoPrev || isTurning}
            onClick={onAdvanceToPreviousPage}
          >
            <span aria-hidden="true" className="issue-view-controls__icon">
              ←
            </span>
            <span>{t('Previous')}</span>
          </button>
          <button
            type="button"
            className="button button--ghost issue-view-controls__button issue-view-controls__button--next"
            disabled={!currentView.canGoNext || isTurning}
            onClick={onAdvanceToNextPage}
          >
            <span>{t('Next')}</span>
            <span aria-hidden="true" className="issue-view-controls__icon">
              →
            </span>
          </button>
        </div>
        <IssueViewPageJump
          currentPage={currentPage}
          pageCount={pageCount}
          isTurning={isTurning}
          onJumpToPage={onJumpToPage}
        />
      </div>

      <div className="issue-view-tools__section issue-view-tools__section--aux">
        <button type="button" className="button button--ghost button--small" onClick={() => void onToggleFullscreen()}>
          {fullscreenActive ? t('Exit fullscreen') : t('Fullscreen')}
        </button>
        <p className="issue-view-tools__hint">{viewerHint}</p>
      </div>
    </section>
  );
}

export function IssueViewReaderChrome({
  currentPage,
  currentView,
  fullscreenActive,
  isTurning,
  issue,
  mobilePanelOpen,
  pageCount,
  session,
  sessionReady,
  showMobileChrome,
  onAdvanceToNextPage,
  onAdvanceToPreviousPage,
  onCloseMobilePanel,
  onJumpToPage,
  onToggleFullscreen,
  onToggleMobilePanel,
}: IssueViewReaderChromeProps) {
  const t = useT();
  const sheetRef = useRef<HTMLDivElement | null>(null);
  useModalFocus(sheetRef, { active: mobilePanelOpen });
  return (
    <>
      {showMobileChrome ? (
        <>
          <div className="issue-view-mobile-topbar">
            <div className="issue-view-mobile-topbar__summary">
              <span className="eyebrow">
                {issue.ownerDisplay
                  ? t('Shared by %s').replace('%s', issue.ownerDisplay)
                  : t('Shared folio')}
              </span>
              <strong>{issue.title}</strong>
              <small aria-live="polite">{`${issue.issue} · ${currentView.rangeLabel}`}</small>
            </div>
            <button
              type="button"
              className="button button--ghost button--small issue-view-mobile-topbar__action"
              aria-expanded={mobilePanelOpen}
              aria-controls="issue-view-mobile-panel"
              onClick={onToggleMobilePanel}
            >
              {t('Details')}</button>
          </div>

          <div className="issue-view-mobile-controls">
            <div className="issue-view-mobile-controls__actions">
              <button
                type="button"
                className="button button--ghost issue-view-controls__button issue-view-mobile-controls__button"
                disabled={!currentView.canGoPrev || isTurning}
                onClick={onAdvanceToPreviousPage}
              >
                {t('Previous')}</button>
              <button
                type="button"
                className="button button--ghost issue-view-controls__button issue-view-mobile-controls__button"
                disabled={!currentView.canGoNext || isTurning}
                onClick={onAdvanceToNextPage}
              >
                {t('Next')}</button>
            </div>
            <div className="issue-view-mobile-controls__aux">
              <IssueViewPageJump
                currentPage={currentPage}
                pageCount={pageCount}
                isTurning={isTurning}
                onJumpToPage={onJumpToPage}
                variant="mobile"
              />
              <button
                type="button"
                className="button button--ghost button--small issue-view-mobile-fullscreen"
                onClick={() => void onToggleFullscreen()}
              >
                {fullscreenActive ? t('Exit fullscreen') : t('Fullscreen')}
              </button>
            </div>
          </div>

          {mobilePanelOpen ? (
            <button
              type="button"
              className="issue-view-mobile-overlay"
              aria-label={t('Close shared folio details')}
              onClick={onCloseMobilePanel}
            />
          ) : null}

          <div
            ref={sheetRef}
            id="issue-view-mobile-panel"
            className={`issue-view-mobile-sheet ${mobilePanelOpen ? 'is-open' : ''}`.trim()}
            role="dialog"
            aria-modal="true"
            aria-label={t('Shared folio details')}
            aria-hidden={!mobilePanelOpen}
            inert={!mobilePanelOpen}
            tabIndex={-1}
          >
            <div className="issue-view-mobile-sheet__card">
              <div className="issue-view-mobile-sheet__header">
                <CloseIconButton onClick={onCloseMobilePanel} />
              </div>
              <div className="issue-view-mobile-sheet__content">
                <IssueViewSharedFolioSection issue={issue} pageCount={pageCount} session={session} sessionReady={sessionReady} />
              </div>
            </div>
          </div>
        </>
      ) : null}

      {fullscreenActive ? (
        <div className="issue-view-fullscreen-controls">
          <button
            type="button"
            className="button button--ghost button--small issue-view-fullscreen-controls__button"
            disabled={!currentView.canGoPrev || isTurning}
            onClick={onAdvanceToPreviousPage}
          >
            {t('Previous')}</button>
          <button
            type="button"
            className="button button--ghost button--small issue-view-fullscreen-controls__button"
            disabled={!currentView.canGoNext || isTurning}
            onClick={onAdvanceToNextPage}
          >
            {t('Next')}</button>
          <CopyLinkButton
            shareId={issue.shareId}
            className="button button--ghost button--small issue-view-fullscreen-controls__button"
          />
          <button
            type="button"
            className="button button--ghost button--small issue-view-fullscreen-controls__button"
            onClick={() => void onToggleFullscreen()}
          >
            {t('Exit fullscreen')}</button>
        </div>
      ) : null}
    </>
  );
}

export function IssueViewSidebar({
  currentPage,
  currentView,
  fullscreenActive,
  isTurning,
  issue,
  pageCount,
  session,
  sessionReady,
  showDesktopSidebar,
  viewerHint,
  onAdvanceToNextPage,
  onAdvanceToPreviousPage,
  onJumpToPage,
  onToggleFullscreen,
}: IssueViewSidebarProps) {
  if (!showDesktopSidebar) {
    return null;
  }

  return (
    <aside className="issue-view-sidebar">
      <div className="issue-view-sidebar__rail">
        <IssueViewSharedFolioSection issue={issue} pageCount={pageCount} session={session} sessionReady={sessionReady} />
        <IssueViewCurrentViewTools
          currentPage={currentPage}
          currentView={currentView}
          fullscreenActive={fullscreenActive}
          isTurning={isTurning}
          pageCount={pageCount}
          viewerHint={viewerHint}
          onAdvanceToNextPage={onAdvanceToNextPage}
          onAdvanceToPreviousPage={onAdvanceToPreviousPage}
          onJumpToPage={onJumpToPage}
          onToggleFullscreen={onToggleFullscreen}
        />
      </div>
    </aside>
  );
}
