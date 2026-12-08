import { QueryClientProvider } from '@tanstack/react-query';
import React, { Suspense } from 'react';
import {
  BrowserRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useNavigationType,
} from 'react-router-dom';

import { OwnerGuard } from './components/layout/OwnerGuard';
import { OwnerLayout } from './components/layout/OwnerLayout';
import { StudentLayout } from './components/layout/StudentLayout';
import { AppErrorBoundary } from './components/ui/ErrorBoundary';
import { Skeleton } from './components/ui/Skeleton';
import { ToastContainer } from './components/ui/Toast';
import { lazyWithReload } from './lib/lazyWithReload';
import { queryClient, TRPCProvider, trpcClient } from './lib/trpc';
import { Home } from './pages/Home';
import { AppProvider, useAppStore } from './store/AppContext';

const Search = lazyWithReload(() =>
  import('./pages/Search').then((loadedModule) => ({ default: loadedModule.Search }))
);
const Detail = lazyWithReload(() =>
  import('./pages/Detail').then((loadedModule) => ({ default: loadedModule.Detail }))
);
const Checkout = lazyWithReload(() =>
  import('./pages/Checkout').then((loadedModule) => ({ default: loadedModule.Checkout }))
);
const MyKos = lazyWithReload(() =>
  import('./pages/MyKos').then((loadedModule) => ({ default: loadedModule.MyKos }))
);
const Profile = lazyWithReload(() =>
  import('./pages/Profile').then((loadedModule) => ({ default: loadedModule.Profile }))
);
const OwnerProfile = lazyWithReload(() =>
  import('./pages/OwnerProfile').then((loadedModule) => ({ default: loadedModule.OwnerProfile }))
);
const OwnerLogin = lazyWithReload(() =>
  import('./pages/owner/OwnerLogin').then((loadedModule) => ({ default: loadedModule.OwnerLogin }))
);

const ResetPassword = lazyWithReload(() =>
  import('./pages/ResetPassword').then((loadedModule) => ({ default: loadedModule.ResetPassword }))
);
const VerifyEmail = lazyWithReload(() =>
  import('./pages/VerifyEmail').then((loadedModule) => ({ default: loadedModule.VerifyEmail }))
);
const Kuitansi = lazyWithReload(() =>
  import('./pages/Kuitansi').then((loadedModule) => ({ default: loadedModule.Kuitansi }))
);
const NotFound = lazyWithReload(() =>
  import('./pages/NotFound').then((loadedModule) => ({ default: loadedModule.NotFound }))
);
const Contact = lazyWithReload(() =>
  import('./pages/Contact').then((loadedModule) => ({ default: loadedModule.Contact }))
);
const Terms = lazyWithReload(() =>
  import('./pages/Terms').then((loadedModule) => ({ default: loadedModule.Terms }))
);
const Privacy = lazyWithReload(() =>
  import('./pages/Privacy').then((loadedModule) => ({ default: loadedModule.Privacy }))
);

const MatchDiscover = lazyWithReload(() =>
  import('./pages/matching/Discover').then((loadedModule) => ({ default: loadedModule.Discover }))
);
const MatchDetail = lazyWithReload(() =>
  import('./pages/matching/Detail').then((loadedModule) => ({ default: loadedModule.Detail }))
);
const MatchProfileForm = lazyWithReload(() =>
  import('./pages/matching/ProfileForm').then((loadedModule) => ({ default: loadedModule.ProfileForm }))
);
const MatchRequests = lazyWithReload(() =>
  import('./pages/matching/Requests').then((loadedModule) => ({ default: loadedModule.Requests }))
);
const MatchMessages = lazyWithReload(() =>
  import('./pages/matching/Messages').then((loadedModule) => ({ default: loadedModule.Messages }))
);
const MatchKosTogether = lazyWithReload(() =>
  import('./pages/matching/KosTogether').then((loadedModule) => ({ default: loadedModule.KosTogether }))
);
const MatchSettings = lazyWithReload(() =>
  import('./pages/matching/Settings').then((loadedModule) => ({ default: loadedModule.Settings }))
);

const AuthPage = lazyWithReload(() =>
  import('./pages/AuthPage').then((loadedModule) => ({ default: loadedModule.AuthPage }))
);

const OwnerDashboard = lazyWithReload(() =>
  import('./pages/owner/Dashboard').then((loadedModule) => ({ default: loadedModule.OwnerDashboard }))
);
const KosManager = lazyWithReload(() =>
  import('./pages/owner/KosManager').then((loadedModule) => ({ default: loadedModule.KosManager }))
);
const ReviewsManager = lazyWithReload(() =>
  import('./pages/owner/ReviewsManager').then((loadedModule) => ({ default: loadedModule.ReviewsManager }))
);

const RouteFallback: React.FC = () => (
  <div
    className="app-container"
    style={{ minHeight: '60vh', paddingTop: '3rem', paddingBottom: '3rem' }}
    role="status"
    aria-live="polite"
  >
    <span
      style={{
        position: 'absolute',
        width: 1,
        height: 1,
        overflow: 'hidden',
        clip: 'rect(0 0 0 0)',
        whiteSpace: 'nowrap',
      }}
    >
      Memuat halaman
    </span>
    <Skeleton width="40%" height="2rem" style={{ marginBottom: '1.5rem' }} />
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 16rem), 1fr))',
        gap: '1rem',
      }}
    >
      <Skeleton height="10rem" borderRadius="var(--radius-md)" />
      <Skeleton height="10rem" borderRadius="var(--radius-md)" />
      <Skeleton height="10rem" borderRadius="var(--radius-md)" />
    </div>
  </div>
);

const ScrollToTop: React.FC = () => {
  const { pathname, search, hash } = useLocation();
  const navigationType = useNavigationType();
  const previousPath = React.useRef<string | null>(null);
  React.useLayoutEffect(() => {
    if (navigationType === 'POP' || hash) {
      return;
    }
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [pathname, search, hash, navigationType]);

  React.useEffect(() => {
    const previous = previousPath.current;
    previousPath.current = pathname;
    if (previous === null || previous === pathname || navigationType === 'POP' || hash) {
      return;
    }
    let frames = 0;
    let raf = 0;
    const move = () => {
      const active = document.activeElement;
      const isMainField =
        active instanceof HTMLElement &&
        /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) &&
        Boolean(active.closest('main'));
      if (isMainField) {
        return;
      }
      const target = document.getElementById('main') ?? document.querySelector<HTMLElement>('h1');
      if (!target) {
        if (++frames < 90) {
          raf = requestAnimationFrame(move);
        }
        return;
      }
      if (!target.hasAttribute('tabindex')) {
        target.setAttribute('tabindex', '-1');
      }
      target.focus({ preventScroll: true });
    };
    raf = requestAnimationFrame(move);
    return () => cancelAnimationFrame(raf);
  }, [pathname, navigationType, hash]);
  return null;
};

const AuthRedirect: React.FC = () => {
  const { authModalOpen, closeAuthModal } = useAppStore();
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  React.useEffect(() => {
    if (!authModalOpen) {
      return;
    }
    closeAuthModal();
    if (pathname === '/masuk') {
      return;
    }
    navigate(`/masuk?next=${encodeURIComponent(pathname + search + hash)}`);
  }, [authModalOpen, closeAuthModal, pathname, search, hash, navigate]);
  return null;
};

const RouteErrorBoundary: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { pathname } = useLocation();
  return <AppErrorBoundary key={pathname}>{children}</AppErrorBoundary>;
};

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
    <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
    <AppProvider>
      <BrowserRouter>
        <a
          href="#main"
          className="skip-link"
          onClick={(event) => {
            const main = document.getElementById('main');
            if (main) {
              event.preventDefault();
              main.focus();
            }
          }}
        >
          Lewati ke konten utama
        </a>
        <ScrollToTop />
        <RouteErrorBoundary>
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route element={<StudentLayout />}>
                <Route path="/" element={<Home />} />
                <Route path="/search" element={<Search />} />
                <Route path="/kos/:id" element={<Detail />} />
                <Route path="/checkout/:id" element={<Checkout />} />
                <Route path="/my-kos" element={<MyKos />} />
                <Route path="/profile" element={<Profile />} />
                <Route path="/profile/:section" element={<Profile />} />
                <Route path="/kuitansi/:receiptNo" element={<Kuitansi />} />
                <Route path="/teman-sekamar" element={<MatchDiscover />} />
                <Route path="/teman-sekamar/profil" element={<MatchProfileForm />} />
                <Route path="/teman-sekamar/p/:id" element={<MatchDetail />} />
                <Route path="/teman-sekamar/permintaan" element={<MatchRequests />} />
                <Route path="/teman-sekamar/pesan" element={<MatchMessages />} />
                <Route path="/teman-sekamar/pesan/:connectionId" element={<MatchMessages />} />
                <Route path="/teman-sekamar/kos/:connectionId" element={<MatchKosTogether />} />
                <Route path="/teman-sekamar/pengaturan" element={<MatchSettings />} />
                <Route path="/owner/:id" element={<OwnerProfile />} />
                <Route path="/owner/login" element={<OwnerLogin />} />
                <Route path="/reset-password" element={<ResetPassword />} />
                <Route path="/verifikasi-email" element={<VerifyEmail />} />
                <Route path="/kontak" element={<Contact />} />
                <Route path="/syarat" element={<Terms />} />
                <Route path="/privasi" element={<Privacy />} />
                <Route path="*" element={<NotFound />} />
              </Route>

              <Route path="/masuk" element={<AuthPage />} />

              <Route element={<OwnerGuard />}>
                <Route element={<OwnerLayout />}>
                  <Route path="/owner/dashboard" element={<OwnerDashboard />} />
                  <Route path="/owner/kos" element={<KosManager />} />
                  <Route path="/owner/reviews" element={<ReviewsManager />} />
                </Route>
              </Route>
            </Routes>
          </Suspense>
        </RouteErrorBoundary>

        <AuthRedirect />
        <ToastContainer />
      </BrowserRouter>
    </AppProvider>
    </TRPCProvider>
    </QueryClientProvider>
  );
}

export default App;
