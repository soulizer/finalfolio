import { lazy, Suspense, useDeferredValue, useEffect } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { SiteSkipLink } from './components/SiteSkipLink';
import { LocaleProvider, useT } from './i18n';
import { SessionProvider } from './session';
import { ConfirmProvider } from './ui/confirm';

const HomePage = lazy(() => import('./routes/HomePage').then((module) => ({ default: module.HomePage })));
const AuthPage = lazy(() => import('./routes/AuthPage').then((module) => ({ default: module.AuthPage })));
const TermsPage = lazy(() => import('./routes/TermsPage').then((module) => ({ default: module.TermsPage })));
const PrivacyPage = lazy(() => import('./routes/PrivacyPage').then((module) => ({ default: module.PrivacyPage })));
const AccountPage = lazy(() => import('./routes/AccountPage').then((module) => ({ default: module.AccountPage })));
const AdminPage = lazy(() => import('./routes/AdminPage').then((module) => ({ default: module.AdminPage })));
const IssueViewPage = lazy(() => import('./routes/IssueViewPage').then((module) => ({ default: module.IssueViewPage })));
const EditorPage = lazy(() => import('./routes/EditorPage').then((module) => ({ default: module.EditorPage })));
const EditorWorksChooser = lazy(() => import('./routes/editor/EditorWorksChooser').then((module) => ({ default: module.EditorWorksChooser })));
const NotFoundPage = lazy(() => import('./routes/NotFoundPage').then((module) => ({ default: module.NotFoundPage })));

function RouteFallback() {
  const t = useT();

  return (
    <div className="route-fallback" role="status" aria-live="polite">
      <span className="route-fallback__mark" aria-hidden="true" />
      <p>{t('Loading')}</p>
    </div>
  );
}

function useRevealObserver(pathname: string) {
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });

    const revealAll = () => {
      document.querySelectorAll<HTMLElement>('[data-reveal]').forEach((node) => node.classList.add('is-visible'));
    };

    // No observer (older engines, embedded webviews): never leave the page blank.
    if (typeof IntersectionObserver === 'undefined') {
      revealAll();
      return undefined;
    }

    const observedNodes = new WeakSet<HTMLElement>();
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.04, rootMargin: '0px 0px -32px 0px' },
    );

    const observeRevealNodes = () => {
      const revealNodes = Array.from(document.querySelectorAll<HTMLElement>('[data-reveal]'));
      revealNodes.forEach((node) => {
        if (observedNodes.has(node) || node.classList.contains('is-visible')) {
          return;
        }

        observedNodes.add(node);
        observer.observe(node);
      });
    };

    observeRevealNodes();

    // Safety net: if a section is skipped (fast scroll, background tab, an
    // observer miss), reveal it anyway instead of leaving hidden content.
    const fallback = window.setTimeout(revealAll, 1200);

    // Route bodies can produce a burst of DOM mutations while they mount. Scan
    // at most once per frame instead of once per mutation record.
    let revealScanFrame = 0;
    const scheduleRevealScan = () => {
      if (revealScanFrame) {
        return;
      }

      revealScanFrame = window.requestAnimationFrame(() => {
        revealScanFrame = 0;
        observeRevealNodes();
      });
    };

    const mutationObserver = new MutationObserver(scheduleRevealScan);
    mutationObserver.observe(document.body, { childList: true, subtree: true });

    const frameId = window.requestAnimationFrame(() => {
      observeRevealNodes();
    });

    return () => {
      window.clearTimeout(fallback);
      window.cancelAnimationFrame(frameId);
      if (revealScanFrame) {
        window.cancelAnimationFrame(revealScanFrame);
        revealScanFrame = 0;
      }
      mutationObserver.disconnect();
      observer.disconnect();
    };
  }, [pathname]);
}

export default function App() {
  const location = useLocation();
  const deferredLocation = useDeferredValue(location);

  useRevealObserver(deferredLocation.pathname);

  return (
    <SessionProvider>
      <LocaleProvider>
      <AppErrorBoundary>
        <ConfirmProvider>
          <SiteSkipLink />
          <Suspense fallback={<RouteFallback />}>
          <Routes location={deferredLocation}>
            <Route path="/" element={<HomePage />} />
            <Route path="/auth" element={<AuthPage />} />
            <Route path="/terms" element={<TermsPage />} />
            <Route path="/privacy" element={<PrivacyPage />} />
            <Route path="/account" element={<AccountPage />} />
            <Route path="/admin" element={<AdminPage />} />
            <Route path="/project/:shareId" element={<IssueViewPage />} />
            <Route path="/editor" element={<EditorWorksChooser />} />
            <Route path="/editor/new" element={<EditorPage />} />
            <Route path="/editor/:projectId" element={<EditorPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
          </Suspense>
        </ConfirmProvider>
      </AppErrorBoundary>
      </LocaleProvider>
    </SessionProvider>
  );
}
