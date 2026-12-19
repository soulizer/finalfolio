import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { MagazinePreview } from '../../components/MagazinePreview';
import { fetchOwnedProjects, duplicateProject } from '../../editor/api';
import { getTemplateLabel } from '../../editor/demoData';
import { hasStoredDraftProject, readDraftProject, clearDraftProject } from '../../editor/storage';
import type { ProjectRecord, ProjectState } from '../../editor/types';
import { countLabel, useLocale, useT } from '../../i18n';
import { useSession } from '../../session';
import { confirmAction } from '../../ui/confirm';

const EDITOR_ENTRY_STORAGE_KEY = 'finalfolio-editor-entry';

function setEditorEntry(entry: 'classic' | 'guided') {
  try {
    window.localStorage.setItem(EDITOR_ENTRY_STORAGE_KEY, entry);
  } catch {
    // Private mode: the editor falls back to its default.
  }
}

function formatUpdated(value: string, locale: string) {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    return value;
  }
  return new Date(parsed).toLocaleDateString(locale === 'zh' ? 'zh-CN' : undefined, {
    month: 'short',
    day: 'numeric',
  });
}

function WorkPreview({ project }: { project: ProjectState }) {
  const assetsById = useMemo(
    () => Object.fromEntries(project.assets.map((asset) => [asset.id, asset])),
    [project.assets],
  );
  const page = project.pages[0];
  if (!page) {
    return <div className="works-card__preview-empty" aria-hidden="true" />;
  }
  return (
    <div className="works-card__preview" aria-hidden="true">
      <div className="magazine-sheet magazine-sheet--editor">
        <MagazinePreview
          issue={project.issue}
          page={page}
          assets={assetsById}
          assetVariant="thumb"
          imageDecoding="async"
          frameRadius={project.frameRadius}
          pageNumber={1}
          localizeContent
        />
      </div>
    </div>
  );
}

/**
 * The editor's front door. Before anything is opened, the user picks a work to
 * continue, a copy to branch from, or a fresh folio — and sees which works are
 * public and how often they have been viewed.
 */
export function EditorWorksChooser() {
  const t = useT();
  const { locale } = useLocale();
  const navigate = useNavigate();
  const { user, ready } = useSession();
  const [projects, setProjects] = useState<ProjectRecord[] | null>(null);
  const [draft, setDraft] = useState<ProjectState | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadedUserRef = useRef<string | null>(null);

  useEffect(() => {
    setDraft(hasStoredDraftProject() ? readDraftProject() : null);
  }, []);

  useEffect(() => {
    if (!ready) {
      return undefined;
    }
    const userId = user?.id ?? null;
    if (!userId) {
      loadedUserRef.current = null;
      setProjects([]);
      return undefined;
    }
    // Window focus refreshes the session object; the list itself must stay put.
    // Only a different account (or the first load) fetches again.
    if (loadedUserRef.current === userId) {
      return undefined;
    }
    loadedUserRef.current = userId;
    let cancelled = false;
    fetchOwnedProjects('', 'active')
      .then((payload) => {
        if (!cancelled) {
          setProjects(
            [...payload.projects].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProjects([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [ready, user?.id]);

  const startNew = async (entry: 'classic' | 'guided') => {
    if (!user) {
      const signIn = await confirmAction({
        title: t('Sign in to save your folio?'),
        body: t('Sign in to keep your progress and share a link. You can also continue as a guest; AI features stay locked.'),
        confirmLabel: t('Sign in'),
        cancelLabel: t('Continue as guest'),
      });
      if (signIn) {
        navigate(`/auth?next=${encodeURIComponent('/editor/new')}`);
        return;
      }
    }
    if (draft) {
      const confirmed = await confirmAction({
        title: t('Start a new folio?'),
        body: t('The unsaved draft in this browser will be replaced. Save it first if you want to keep it.'),
        confirmLabel: t('Start new'),
        cancelLabel: t('Cancel'),
      });
      if (!confirmed) {
        return;
      }
      // Confirming "start new" replaces the local draft, so remove it before
      // the editor mounts. Otherwise /editor/new reopens the old draft and the
      // photo-first entry never appears.
      clearDraftProject();
      setDraft(null);
    }
    setEditorEntry(entry);
    navigate('/editor/new');
  };

  const continueDraft = () => {
    setEditorEntry('classic');
    navigate('/editor/new');
  };

  const openProject = async (record: ProjectRecord, { force = false } = {}) => {
    if (record.share.enabled && !force) {
      const confirmed = await confirmAction({
        title: t('This folio is public'),
        body: t('Editing updates the public link visitors see. To keep the current version, edit a copy instead.'),
        confirmLabel: t('Continue editing'),
        cancelLabel: t('Cancel'),
      });
      if (!confirmed) {
        return;
      }
    }
    navigate(`/editor/${record.id}`);
  };

  const editCopy = async (record: ProjectRecord) => {
    setBusyId(record.id);
    setError(null);
    try {
      const copy = await duplicateProject(record.id);
      navigate(`/editor/${copy.id}`);
    } catch {
      setError(t('Could not create a copy. Try again.'));
    } finally {
      setBusyId(null);
    }
  };

  const discardDraft = async () => {
    const confirmed = await confirmAction({
      title: t('Discard the local draft?'),
      body: t('This cannot be undone. Saved works are not affected.'),
      confirmLabel: t('Discard draft'),
      cancelLabel: t('Cancel'),
      tone: 'danger',
    });
    if (!confirmed) {
      return;
    }
    clearDraftProject();
    setDraft(null);
  };

  return (
    <div className="works-screen">
      <header className="works-screen__header">
        <div className="works-screen__brand">
          <strong>FINALFOLIO</strong>
          <span>{t('Editor')}</span>
        </div>
        <div className="works-screen__account">
          {user ? (
            <>
              <span>{user.username ?? user.email}</span>
              <Link className="button button--ghost button--small" to="/account">
                {t('My Account')}
              </Link>
            </>
          ) : ready ? (
            <Link className="button button--ghost button--small" to="/auth?next=/editor">
              {t('Sign in')}
            </Link>
          ) : null}
        </div>
      </header>

      <main className="works-screen__main">
        <section className="works-screen__intro">
          <p className="eyebrow">{t('Folios')}</p>
          <h1>{t('Your works')}</h1>
          <p>{t('Continue a folio, branch from a copy, or begin a new one. Public works show their link and views before you open them.')}</p>
        </section>

        <section className="works-start" aria-label={t('Start a new folio')}>
          <div className="works-start__option">
            <button
              type="button"
              className={`button ${draft ? 'button--ghost' : 'button--primary'}`}
              onClick={() => void startNew('guided')}
            >
              {t('Start from photos')}
            </button>
            <p>{t('Upload, arrange and write with the guided studio.')}</p>
          </div>
          <div className="works-start__option">
            <button type="button" className="button button--ghost" onClick={() => void startNew('classic')}>
              {t('New folio')}
            </button>
            <p>{t('Open the full editor with a six-page starter sequence.')}</p>
          </div>
        </section>

        {draft ? (
          <section className="works-draft" aria-label={t('Local draft')}>
            <div>
              <span className="panel-tag panel-tag--soft works-draft__tag">{t('Local draft')}</span>
              <strong>{draft.title}</strong>
              <p>
                {countLabel(draft.pages.length, '1 page', '%s pages')} ·{' '}
                {t('Stored in this browser. Save it to keep it on your account.')}
              </p>
            </div>
            <div className="works-draft__actions">
              <button type="button" className="button button--primary button--small" onClick={continueDraft}>
                {t('Continue draft')}
              </button>
              <button type="button" className="button button--ghost button--small" onClick={() => void discardDraft()}>
                {t('Discard')}
              </button>
            </div>
          </section>
        ) : null}

        <section className="works-list" aria-label={t('Your saved works')}>
          <div className="works-list__heading">
            <h2>{t('Saved works')}</h2>
            {projects ? <span>{countLabel(projects.length, '1 folio', '%s folios')}</span> : null}
          </div>

          {!ready || projects === null ? (
            <p className="panel-note">{t('Loading your works…')}</p>
          ) : !user ? (
            <div className="works-empty">
              <strong>{t('Sign in to keep your works')}</strong>
              <p>{t('Saved folios, share links and view counts appear here once you sign in.')}</p>
              <Link className="button button--primary button--small" to="/auth?next=/editor">
                {t('Sign in')}
              </Link>
            </div>
          ) : projects.length === 0 ? (
            <div className="works-empty">
              <strong>{t('No saved works yet')}</strong>
              <p>{t('Start a folio above; it appears here after you save it.')}</p>
            </div>
          ) : (
            <div className="works-grid">
              {projects.map((record) => {
                const share = record.share;
                const views = share.views ?? 0;
                return (
                  <article className="works-card" key={record.id}>
                    <WorkPreview project={record.project} />
                    <div className="works-card__body">
                      <div className="works-card__status">
                        <span className={`works-status ${share.enabled ? 'is-live' : ''}`}>
                          {share.enabled ? t('Public') : t('Private')}
                        </span>
                        <span className="works-card__updated">{t('Updated %s').replace('%s', formatUpdated(record.updatedAt, locale))}</span>
                      </div>
                      <strong className="works-card__title">{record.project.title}</strong>
                      <p className="works-card__meta">
                        {record.project.issue} · {countLabel(record.project.pages.length, '1 page', '%s pages')} ·{' '}
                        {share.enabled
                          ? views > 0
                            ? countLabel(views, 'Viewed 1 time', 'Viewed %s times')
                            : t('No views yet')
                          : t('Not shared')}
                      </p>
                      {share.enabled ? (
                        <p className="works-card__warning">{t('Editing updates the public link.')}</p>
                      ) : null}
                    </div>
                    <div className="works-card__actions">
                      {share.enabled ? (
                        <>
                          <button
                            type="button"
                            className="button button--primary button--small"
                            disabled={busyId === record.id}
                            onClick={() => void openProject(record)}
                          >
                            {t('Continue editing')}
                          </button>
                          <button
                            type="button"
                            className="button button--ghost button--small"
                            disabled={busyId === record.id}
                            onClick={() => void editCopy(record)}
                          >
                            {busyId === record.id ? t('Copying…') : t('Edit a copy')}
                          </button>
                          <Link className="button button--ghost button--small" to={share.path ?? '#'} target="_blank" rel="noreferrer">
                            {t('Open public link')}
                          </Link>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="button button--primary button--small"
                            onClick={() => void openProject(record)}
                          >
                            {t('Continue editing')}
                          </button>
                          <button
                            type="button"
                            className="button button--ghost button--small"
                            disabled={busyId === record.id}
                            onClick={() => void editCopy(record)}
                          >
                            {busyId === record.id ? t('Copying…') : t('Duplicate')}
                          </button>
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
          {error ? <p className="panel-note works-error">{error}</p> : null}
        </section>
      </main>
    </div>
  );
}
