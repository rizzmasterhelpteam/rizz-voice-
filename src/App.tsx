import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Dumbbell,
  Layers,
  Mic,
  User as UserIcon,
} from 'lucide-react';
import type {
  AppTab,
  DailyUsageState,
  SavedSession,
  UserProfile,
} from './types';
import { apiClient, ApiError } from './lib/client';
import {
  clearCachedSessionSnapshot,
  clearCoachDraft,
  loadCachedSessionSnapshot,
  saveCachedSessionSnapshot,
  saveLastEmail,
} from './lib/cache';
import { AuthScreens, type AuthStep } from './components/AuthScreens';
import { PaywallScreen } from './components/PaywallScreen';
import { CoachScreens, type CoachViewMode } from './components/CoachScreens';
import { PracticeScreens } from './components/PracticeScreens';
import {
  AccountScreens,
  SessionsScreen,
  type AccountSubView,
} from './components/AccountScreens';
import { BrandMark } from './components/BrandMark';

type TopStage = 'auth' | 'paywall' | 'app';

function resolveInitialView(
  cached: ReturnType<typeof loadCachedSessionSnapshot>,
  hasAutostart: boolean
): {
  stage: TopStage;
  authStep: AuthStep;
  user: UserProfile | null;
  sessions: SavedSession[];
  activeTab: AppTab;
  coachView: CoachViewMode;
} {
  if (hasAutostart || !cached) {
    return {
      stage: 'auth',
      authStep: 'welcome',
      user: null,
      sessions: [],
      activeTab: 'talk',
      coachView: 'home',
    };
  }

  const u = cached.user;
  if (!u.emailVerified) {
    return {
      stage: 'auth',
      authStep: 'verify_email',
      user: u,
      sessions: cached.sessions,
      activeTab: 'talk',
      coachView: 'home',
    };
  }
  if (!u.onboardingCompleted) {
    return {
      stage: 'auth',
      authStep: 'goal',
      user: u,
      sessions: cached.sessions,
      activeTab: 'talk',
      coachView: 'home',
    };
  }
  if (!u.subscription.entitled) {
    const allowedUnpaidTab = cached.activeTab === 'sessions' || cached.activeTab === 'you';
    return {
      stage: allowedUnpaidTab ? 'app' : 'paywall',
      authStep: 'welcome',
      user: u,
      sessions: cached.sessions,
      activeTab: allowedUnpaidTab ? cached.activeTab : 'talk',
      coachView: 'home',
    };
  }

  return {
    stage: 'app',
    authStep: 'welcome',
    user: u,
    sessions: cached.sessions,
    activeTab: cached.activeTab,
    coachView: cached.coachView,
  };
}

export default function App() {
  const initialRef = React.useRef<ReturnType<typeof resolveInitialView> | null>(null);
  if (!initialRef.current) {
    const params =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const hasAutostart = Boolean(params?.get('autostart'));
    initialRef.current = resolveInitialView(
      hasAutostart ? null : loadCachedSessionSnapshot(),
      hasAutostart
    );
  }
  const initial = initialRef.current;

  const [stage, setStage] = useState<TopStage>(initial.stage);
  const [authStep, setAuthStep] = useState<AuthStep>(initial.authStep);
  const [user, setUser] = useState<UserProfile | null>(initial.user);
  const [sessions, setSessions] = useState<SavedSession[]>(initial.sessions);
  const [restoringSession, setRestoringSession] = useState<boolean>(() => !initial.user);

  const [activeTab, setActiveTab] = useState<AppTab>(initial.activeTab);
  const [coachView, setCoachView] = useState<CoachViewMode>(initial.coachView);
  const [selectedSession, setSelectedSession] = useState<SavedSession | null>(null);
  const [accountSubView, setAccountSubView] = useState<AccountSubView>('profile');
  const [reportExcerpt, setReportExcerpt] = useState('');
  const [publicLegalDoc, setPublicLegalDoc] = useState<'terms' | 'privacy' | null>(null);

  const loadUserSessions = async () => {
    try {
      const res = await apiClient.listSessions();
      if (Array.isArray(res?.sessions)) {
        setSessions(res.sessions);
      }
    } catch {
      // Keep any cached sessions on transient offline errors
    }
  };

  // Persist non-sensitive UI snapshot locally so reload restores cached data instantly
  useEffect(() => {
    if (!user) return;
    saveLastEmail(user.email);
    saveCachedSessionSnapshot({
      user,
      sessions,
      activeTab,
      coachView: coachView === 'recap' ? 'home' : coachView,
    });
  }, [user, sessions, activeTab, coachView]);

  // Boot session restoration (verifies HttpOnly cookie via /api/auth/me) or preview autostart
  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('autostart');

    if (mode === '1') {
      void apiClient
        .signIn({ email: 'alex@example.com', password: 'RizzVoice2026!' })
        .then((res) => {
          if (cancelled) return;
          setUser(res.user);
          void loadUserSessions();
          setStage(res.user.subscription.entitled ? 'app' : 'paywall');
          setActiveTab('talk');
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setRestoringSession(false);
        });
      return () => {
        cancelled = true;
      };
    }

    if (mode === 'paywall') {
      void apiClient
        .signIn({ email: 'sam@example.com', password: 'RizzVoice2026!' })
        .then((res) => {
          if (cancelled) return;
          setUser(res.user);
          void loadUserSessions();
          setStage('paywall');
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setRestoringSession(false);
        });
      return () => {
        cancelled = true;
      };
    }

    void apiClient
      .getSession()
      .then((res) => {
        if (cancelled) return;
        if (!res.authenticated || !res.user) {
          clearCachedSessionSnapshot();
          setUser(null);
          setSessions([]);
          setSelectedSession(null);
          setCoachView('home');
          setActiveTab('talk');
          setAuthStep('welcome');
          setStage('auth');
          return;
        }
        const freshUser = res.user;
        setUser(freshUser);
        void loadUserSessions();

        if (!freshUser.emailVerified) {
          setAuthStep('verify_email');
          setStage('auth');
        } else if (!freshUser.onboardingCompleted) {
          setAuthStep('goal');
          setStage('auth');
        } else if (!freshUser.subscription.entitled) {
          setStage((prev) =>
            prev === 'app' && (activeTab === 'sessions' || activeTab === 'you') ? 'app' : 'paywall'
          );
        } else {
          setStage('app');
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          clearCachedSessionSnapshot();
          setUser(null);
          setSessions([]);
          setSelectedSession(null);
          setCoachView('home');
          setActiveTab('talk');
          setAuthStep('welcome');
          setStage('auth');
        }
      })
      .finally(() => {
        if (!cancelled) setRestoringSession(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleAuthenticated = (authedUser: UserProfile, nextStep?: AuthStep) => {
    setUser(authedUser);
    void loadUserSessions();

    if (nextStep) {
      setAuthStep(nextStep);
      setStage('auth');
      return;
    }

    if (!authedUser.emailVerified) {
      setAuthStep('verify_email');
      setStage('auth');
      return;
    }

    if (!authedUser.onboardingCompleted) {
      setAuthStep('goal');
      setStage('auth');
      return;
    }

    if (authedUser.subscription.entitled) {
      setStage('app');
      setActiveTab('talk');
      setCoachView('home');
    } else {
      setStage('paywall');
    }
  };

  const handleIntensityDone = (updatedUser: UserProfile) => {
    setUser(updatedUser);
    if (updatedUser.subscription.entitled) {
      setStage('app');
      setActiveTab('talk');
      setCoachView('home');
    } else {
      setStage('paywall');
    }
  };

  const handleSubscribed = (updatedUser: UserProfile) => {
    setUser(updatedUser);
    void loadUserSessions();
    setStage('app');
    setActiveTab('talk');
    setCoachView('home');
  };

  const handleSignOut = async () => {
    const prevUserId = user?.id;
    await apiClient.signOut();
    clearCachedSessionSnapshot();
    if (prevUserId) clearCoachDraft(prevUserId);
    setUser(null);
    setSessions([]);
    setSelectedSession(null);
    setAccountSubView('profile');
    setCoachView('home');
    setActiveTab('talk');
    setAuthStep('welcome');
    setStage('auth');
  };

  const handleUsageUpdated = (usage: DailyUsageState) => {
    setUser((prev) => (prev ? { ...prev, usage } : prev));
  };

  const handleSessionSaved = (saved: SavedSession) => {
    setSessions((prev) => {
      const list = Array.isArray(prev) ? prev : [];
      return [saved, ...list.filter((s) => s.id !== saved.id)];
    });
  };

  const handleDeleteSession = async (id: string) => {
    await apiClient.deleteSession(id);
    setSessions((prev) => (Array.isArray(prev) ? prev.filter((s) => s.id !== id) : []));
  };

  const handleTabSelect = (tab: AppTab) => {
    // Coaching & Practice require an active paid entitlement; Sessions & You remain accessible always
    if ((tab === 'talk' || tab === 'practice') && user && !user.subscription.entitled) {
      setStage('paywall');
      return;
    }
    setActiveTab(tab);
    setSelectedSession(null);
    if (tab === 'you') setAccountSubView('profile');
    if (tab === 'talk') setCoachView('home');
    setStage('app');
  };

  // Public Legal Document Overlay (accessible from Welcome, Age Verification, Sign Up, Paywall)
  if (publicLegalDoc) {
    const isPrivacy = publicLegalDoc === 'privacy';
    return (
      <div className="min-h-screen bg-[#111113] text-[#F5F5F5] flex flex-col">
        <header className="flex items-center justify-between px-4 py-3 pt-safe max-w-2xl mx-auto w-full">
          <button
            type="button"
            onClick={() => setPublicLegalDoc(null)}
            aria-label="Close legal document"
            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl hover:bg-[#1B1B1F]"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <BrandMark size="sm" />
          <span className="w-[44px]" aria-hidden="true" />
        </header>
        <main className="flex-1 px-5 py-4 max-w-2xl mx-auto w-full space-y-5">
          <div>
            <h1 className="text-3xl font-bold tracking-tight">
              {isPrivacy ? 'Privacy policy' : 'Terms of use'}
            </h1>
            <p className="text-xs text-[#8E8E98] mt-1">Rizz Voice · Terms &amp; Policies</p>
          </div>
          <div className="space-y-4 text-sm text-[#D4D4D8] leading-relaxed">
            {isPrivacy ? (
              <>
                <p>
                  Rizz Voice collects your account email and display name to manage authentication and verify your Google Play subscription entitlement.
                </p>
                <p>
                  Spoken audio is processed by AI strictly to deliver real-time voice coaching and transcription, and is not stored longer than needed to generate your reply.
                </p>
                <p>
                  Transcript saving is optional and controlled inside Privacy &amp; data. You may export or permanently delete your account and saved data at any time.
                </p>
              </>
            ) : (
              <>
                <p>
                  All coaching and roleplay responses in Rizz Voice are generated by AI.
                </p>
                <p>
                  An active Weekly or Monthly subscription is required before AI coaching begins, giving you unlimited sessions (up to 5 minutes max per talk). Subscriptions renew automatically in Google Play until canceled.
                </p>
                <p>
                  Use Rizz Voice respectfully. Harassment, manipulation, coercion, and non-consensual behavior are prohibited.
                </p>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={() => setPublicLegalDoc(null)}
            className="w-full min-h-[48px] rounded-xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold"
          >
            Done
          </button>
        </main>
      </div>
    );
  }

  // Initial cold-boot check when no local cache is present yet (avoids flashing Welcome before cookie check resolves)
  if (restoringSession && !user) {
    return (
      <div className="min-h-screen bg-[#111113] text-[#F5F5F5] flex flex-col items-center justify-center gap-4 px-5">
        <BrandMark size="md" />
        <p className="text-xs text-[#8E8E98]">Restoring your session…</p>
      </div>
    );
  }

  // Stage 1: Auth & Onboarding
  if (stage === 'auth' || !user) {
    return (
      <AuthScreens
        step={authStep}
        onStepChange={setAuthStep}
        currentUser={user}
        onAuthenticated={handleAuthenticated}
        onIntensityDone={handleIntensityDone}
        onOpenLegal={(doc) => setPublicLegalDoc(doc)}
      />
    );
  }

  // Stage 2: Standalone Hard Paywall
  if (stage === 'paywall') {
    return (
      <PaywallScreen
        user={user}
        onSubscribed={handleSubscribed}
        onUserUpdated={(u) => setUser(u)}
        onBack={() => {
          // Back returns to onboarding recap or account settings — NEVER grants coaching access
          if (!user.onboardingCompleted) {
            setAuthStep('plan_ready');
            setStage('auth');
          } else {
            setActiveTab('you');
            setAccountSubView('profile');
            setStage('app');
          }
        }}
        onOpenAccountHelp={() => {
          setActiveTab('you');
          setAccountSubView('profile');
          setStage('app');
        }}
        onOpenLegal={(doc) => setPublicLegalDoc(doc)}
      />
    );
  }

  // Stage 3: Main App Shell (Responsive Desktop Sidebar + Android Bottom Tab Bar)
  const hideBottomBar =
    activeTab === 'talk' && (coachView === 'session' || coachView === 'mic_consent');
  const hideMobileTopBrandBar =
    hideBottomBar ||
    (activeTab === 'you' && accountSubView !== 'profile') ||
    (activeTab === 'sessions' && selectedSession !== null);

  const navItems: Array<{ id: AppTab; label: string; mobileLabel: string; icon: React.ReactNode }> = [
    { id: 'talk', label: 'Talk', mobileLabel: 'Talk', icon: <Mic className="w-5 h-5" /> },
    { id: 'practice', label: 'Practice', mobileLabel: 'Practice', icon: <Dumbbell className="w-5 h-5" /> },
    { id: 'sessions', label: 'Sessions Summary', mobileLabel: 'Summary', icon: <Layers className="w-5 h-5" /> },
    { id: 'you', label: 'You', mobileLabel: 'You', icon: <UserIcon className="w-5 h-5" /> },
  ];

  return (
    <div className="min-h-screen bg-[#111113] text-[#F5F5F5] flex flex-col lg:flex-row">
      {/* Desktop Navigation Rail */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 border-r border-[#23232A] bg-[#141417] p-5 justify-between sticky top-0 h-screen">
        <div className="space-y-8">
          <div className="px-2 pt-1">
            <BrandMark size="md" />
          </div>

          <nav aria-label="Primary navigation" className="space-y-1.5">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleTabSelect(item.id)}
                  className={`w-full min-h-[46px] px-3.5 rounded-xl flex items-center gap-3 text-sm font-semibold transition-colors ${
                    active
                      ? 'bg-[#241517] text-[#F5F5F5] border border-[#E53935]/40'
                      : 'text-[#A1A1AA] hover:text-[#F5F5F5] hover:bg-[#1C1C22]'
                  }`}
                >
                  <span className={active ? 'text-[#E53935]' : ''}>{item.icon}</span>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Subscription & Allowance Summary */}
        <div className="p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] space-y-2 text-xs">
          <p className="font-semibold text-[#F5F5F5]">
            {user.subscription.entitled
              ? user.subscription.productTitle || 'Active Subscription'
              : 'Subscription required'}
          </p>
          <p className="text-[#A1A1AA]">
            {user.subscription.entitled
              ? 'Unlimited sessions · 5 min max per talk'
              : 'Subscribe to unlock AI voice coaching.'}
          </p>
          {!user.subscription.entitled && (
            <button
              type="button"
              onClick={() => setStage('paywall')}
              className="mt-1 w-full min-h-[38px] rounded-lg bg-[#E53935] hover:bg-[#F04540] text-white font-semibold"
            >
              View plans
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Compact Mobile Top Brand Bar */}
        {!hideMobileTopBrandBar && (
          <header className="lg:hidden sticky top-0 z-30 h-14 px-4 bg-[#111113]/92 backdrop-blur-md border-b border-[#202026] flex items-center justify-between pt-safe">
            <span className="w-[44px]" aria-hidden="true" />
            <BrandMark size="sm" />
            <span className="w-[44px]" aria-hidden="true" />
          </header>
        )}

        <main className="flex-1">
          {activeTab === 'talk' && user.subscription.entitled && (
            <CoachScreens
              user={user}
              recentSessions={sessions}
              viewMode={coachView}
              onViewModeChange={setCoachView}
              onStartPractice={() => handleTabSelect('practice')}
              onOpenSessionDetail={(sess) => {
                setSelectedSession(sess);
                setActiveTab('sessions');
              }}
              onUserUpdated={(u) => setUser(u)}
              onUsageUpdated={handleUsageUpdated}
              onSessionSaved={handleSessionSaved}
              onRequireSubscription={() => setStage('paywall')}
              onReportResponse={(excerpt) => {
                setReportExcerpt(excerpt);
                setActiveTab('you');
                setAccountSubView('report');
              }}
            />
          )}

          {activeTab === 'practice' && user.subscription.entitled && (
            <PracticeScreens
              user={user}
              onUsageUpdated={handleUsageUpdated}
              onSessionSaved={handleSessionSaved}
              onRequireSubscription={() => setStage('paywall')}
              onBackHome={() => {
                setActiveTab('talk');
                setCoachView('home');
              }}
            />
          )}

          {activeTab === 'sessions' && (
            <SessionsScreen
              user={user}
              sessions={sessions}
              selectedSession={selectedSession}
              onSelectSession={setSelectedSession}
              onDeleteSession={handleDeleteSession}
              onStartCoaching={() => {
                setActiveTab('talk');
                setCoachView('home');
              }}
              onOpenPaywall={() => setStage('paywall')}
            />
          )}

          {activeTab === 'you' && (
            <AccountScreens
              user={user}
              subView={accountSubView}
              reportExcerpt={reportExcerpt}
              onSubViewChange={setAccountSubView}
              onUserUpdated={(u) => setUser(u)}
              onSessionsCleared={() => setSessions([])}
              onSignOut={() => void handleSignOut()}
              onOpenPaywall={() => setStage('paywall')}
            />
          )}
        </main>

        {/* Mobile Fixed Bottom Navigation Bar (4 ergonomic touch targets) */}
        {!hideBottomBar && (
          <nav
            aria-label="Bottom navigation"
            className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-[#141417]/95 backdrop-blur-md border-t border-[#23232A] pb-safe"
          >
            <div className="grid grid-cols-4 h-16 max-w-md mx-auto">
              {navItems.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleTabSelect(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`flex flex-col items-center justify-center gap-1 min-h-[48px] transition-colors ${
                      active ? 'text-[#E53935]' : 'text-[#8E8E98] hover:text-[#F5F5F5]'
                    }`}
                  >
                    {item.icon}
                    <span className="text-[11px] font-medium tracking-tight whitespace-nowrap">
                      {item.mobileLabel}
                    </span>
                  </button>
                );
              })}
            </div>
          </nav>
        )}
      </div>
    </div>
  );
}
