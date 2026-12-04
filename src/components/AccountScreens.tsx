import { PrivateNotes } from './PrivateNotes';
import { canUseAi } from '../lib/policy';
import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CreditCard,
  Download,
  ExternalLink,
  Flag,
  HelpCircle,
  LogOut,
  MessageSquare,
  Mic,
  RefreshCw,
  Search,
  Shield,
  Sliders,
  Trash2,
} from 'lucide-react';
import type { CoachIntensity, SavedSession, UserProfile } from '../types';
import { INTENSITY_META } from '../lib/policy';
import { apiClient, ApiError } from '../lib/client';
import { getGooglePlaySubscriptionsUrl, restoreAccountPurchases } from '../lib/billing';
import { BrandMark } from './BrandMark';
import { CoachAvatar } from './CoachAvatar';

export type AccountSubView =
  | 'profile'
  | 'voice_animation'
  | 'privacy_data'
  | 'subscription'
  | 'delete_account'
  | 'help'
  | 'report'
  | 'privacy_policy'
  | 'terms';

interface SessionsViewProps {
  user: UserProfile;
  sessions: SavedSession[];
  selectedSession: SavedSession | null;
  onSelectSession: (session: SavedSession | null) => void;
  onDeleteSession: (id: string) => Promise<void>;
  onStartCoaching: () => void;
  onOpenPaywall: () => void;
}

export const SessionsScreen: React.FC<SessionsViewProps> = ({
  user,
  sessions,
  selectedSession,
  onSelectSession,
  onDeleteSession,
  onStartCoaching,
  onOpenPaywall,
}) => {
  const [query, setQuery] = useState('');
  const [showExchange, setShowExchange] = useState(false);

  useEffect(() => {
    setShowExchange(false);
  }, [selectedSession?.id]);

  const safeSessions = Array.isArray(sessions) ? sessions : [];
  const filtered = query.trim()
    ? safeSessions.filter(
        (s) =>
          (s.title || '').toLowerCase().includes(query.toLowerCase()) ||
          (s.summary || '').toLowerCase().includes(query.toLowerCase()) ||
          (s.recap?.whatHappened || '').toLowerCase().includes(query.toLowerCase()) ||
          (s.recap?.conclusion || '').toLowerCase().includes(query.toLowerCase())
      )
    : safeSessions;

  const exportSingleSession = (session: SavedSession) => {
    const blob = new Blob([JSON.stringify(session, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rizz-voice-summary-${session.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Detailed Session Summary View
  if (selectedSession) {
    const whatHappened =
      selectedSession.recap?.whatHappened ||
      selectedSession.summary ||
      selectedSession.recap?.keep ||
      'Session summary recorded.';
    const conclusion =
      selectedSession.recap?.conclusion ||
      selectedSession.recap?.nextAttempt ||
      selectedSession.recap?.improve ||
      'Keep your next step clear and low-pressure.';
    const turnsList = Array.isArray(selectedSession.turns) ? selectedSession.turns : [];

    return (
      <div className="px-5 pt-4 pb-24 lg:pb-10 max-w-2xl mx-auto w-full space-y-5">
        <header className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onSelectSession(null)}
            aria-label="Back to Sessions Summary"
            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl hover:bg-[#1B1B1F]"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="text-center min-w-0">
            <h1 className="text-base font-bold truncate">{selectedSession.title}</h1>
            <p className="text-xs text-[#A1A1AA]">
              {new Date(selectedSession.createdAt).toLocaleDateString()} ·{' '}
              {(INTENSITY_META[selectedSession.intensity] ?? INTENSITY_META.straight_talk).label}
            </p>
          </div>
          <span className="w-[44px]" aria-hidden="true" />
        </header>

        {/* Short What Happened + Conclusion Summary */}
        <div className="p-5 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] space-y-4">
          <div className="space-y-1">
            <p className="text-xs font-semibold text-[#8E8E98]">What happened</p>
            <p className="text-sm sm:text-base text-[#F5F5F5] leading-relaxed">{whatHappened}</p>
          </div>

          <div className="pt-3 border-t border-[#26262E] flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 mt-0.5 shrink-0" />
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-[#8E8E98]">Conclusion</p>
              <p className="text-sm sm:text-base text-[#F5F5F5] font-medium leading-relaxed">
                {conclusion}
              </p>
            </div>
          </div>
        </div>

        {/* Optional Collapsible Full Exchange */}
        {turnsList.length > 0 && (
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => setShowExchange((v) => !v)}
              className="w-full min-h-[44px] px-4 rounded-xl bg-[#18181D] border border-[#2A2A32] hover:border-[#3A3A44] flex items-center justify-between text-xs font-medium text-[#A1A1AA]"
            >
              <span>
                {showExchange
                  ? 'Hide full exchange'
                  : `View full exchange (${turnsList.length} messages)`}
              </span>
              <ChevronDown
                className={`w-4 h-4 transition-transform ${showExchange ? 'rotate-180' : ''}`}
              />
            </button>

            {showExchange && (
              <div className="space-y-3">
                {turnsList.map((turn) => (
                  <div key={turn.id} className="flex items-start gap-3">
                    {turn.role === 'user' ? (
                      <span className="w-9 h-9 rounded-full bg-[#2A2A32] text-xs font-bold text-[#F5F5F5] inline-flex items-center justify-center shrink-0">
                        You
                      </span>
                    ) : (
                      <CoachAvatar variant="mini" expression={turn.expression || 'straight_talk'} />
                    )}
                    <div className="flex-1 p-3.5 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] text-sm text-[#E4E4E7] leading-relaxed">
                      <p className="text-[11px] font-semibold text-[#8E8E98] mb-1">
                        {turn.role === 'user'
                          ? 'You'
                          : turn.role === 'roleplay'
                            ? 'Roleplay partner'
                            : 'Coach'}
                      </p>
                      <p>{turn.text}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 pt-2">
          <button
            type="button"
            onClick={() => exportSingleSession(selectedSession)}
            className="min-h-[48px] rounded-xl border border-[#34343D] hover:bg-[#1B1B1F] text-sm font-medium inline-flex items-center justify-center gap-2"
          >
            <Download className="w-4 h-4" />
            Export
          </button>
          <button
            type="button"
            onClick={async () => {
              await onDeleteSession(selectedSession.id);
              onSelectSession(null);
            }}
            className="min-h-[48px] rounded-xl border border-[#34343D] hover:bg-[#2A1517] hover:border-[#E53935]/50 text-sm font-medium inline-flex items-center justify-center gap-2 text-[#FF9B98]"
          >
            <Trash2 className="w-4 h-4" />
            Delete
          </button>
        </div>

        <button
          type="button"
          onClick={canUseAi(user) ? onStartCoaching : onOpenPaywall}
          className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold"
        >
          {canUseAi(user) ? 'Start a new talk' : 'Subscribe to start talking'}
        </button>
      </div>
    );
  }

  // Empty State
  if (safeSessions.length === 0) {
    return (
      <div className="px-5 pt-6 pb-24 max-w-md mx-auto w-full text-center space-y-5">
        <h1 className="text-3xl font-bold tracking-tight text-left">Sessions Summary</h1>
        <CoachAvatar
          variant="hero"
          expression="idle"
          reducedMotion={user.preferences.reducedMotion}
          className="h-[200px]"
        />
        <div className="space-y-2">
          <h2 className="text-2xl font-bold">No summaries saved yet.</h2>
          <p className="text-sm text-[#A1A1AA]">
            Finish a talk or practice round to get a short summary of what happened and a clear conclusion.
          </p>
        </div>
        <button
          type="button"
          onClick={canUseAi(user) ? onStartCoaching : onOpenPaywall}
          className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold inline-flex items-center justify-center gap-2"
        >
          <MessageSquare className="w-4 h-4" />
          {canUseAi(user) ? 'Talk to Coach' : 'View subscription plans'}
        </button>
      </div>
    );
  }

  return (
    <div className="px-5 pt-4 pb-24 lg:pb-10 max-w-3xl mx-auto w-full space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Sessions Summary</h1>
          <p className="text-xs text-[#8E8E98] mt-1">
            Short recap of what happened and the conclusion from each session.
          </p>
        </div>
        {!canUseAi(user) && (
          <button
            type="button"
            onClick={onOpenPaywall}
            className="text-xs font-semibold text-[#E53935] underline"
          >
            Subscribe to start new coaching
          </button>
        )}
      </div>

      <div className="relative">
        <Search className="w-4 h-4 text-[#8E8E98] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search summaries..."
          aria-label="Search session summaries"
          className="w-full min-h-[48px] pl-10 pr-4 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-sm text-[#F5F5F5] placeholder-[#71717A] focus:outline-none focus:border-[#E53935]"
        />
      </div>

      <div className="space-y-3">
        {filtered.length === 0 ? (
          <p className="text-sm text-[#A1A1AA] py-6 text-center">
            No summaries matched &ldquo;{query}&rdquo;.
          </p>
        ) : (
          filtered.map((session) => {
            const whatHappened = session.recap?.whatHappened || session.summary;
            const conclusion = session.recap?.conclusion || session.recap?.nextAttempt;
            const styleLabel = (INTENSITY_META[session.intensity] ?? INTENSITY_META.straight_talk)
              .label;
            return (
              <button
                key={session.id}
                type="button"
                onClick={() => onSelectSession(session)}
                className="w-full p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] hover:border-[#42424E] text-left flex items-center justify-between gap-3 transition-colors"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <span className="w-10 h-10 rounded-xl bg-[#25252D] text-[#D4D4D8] inline-flex items-center justify-center shrink-0 mt-0.5">
                    <MessageSquare className="w-4 h-4" />
                  </span>
                  <div className="min-w-0 space-y-1">
                    <p className="font-semibold text-base text-[#F5F5F5] truncate">
                      {session.title}
                    </p>
                    <p className="text-xs text-[#8E8E98]">
                      {new Date(session.createdAt).toLocaleDateString()} · {styleLabel}
                    </p>
                    <p className="text-sm text-[#D4D4D8] line-clamp-2">{whatHappened}</p>
                    {conclusion && (
                      <p className="text-xs text-[#A1A1AA] line-clamp-1 pt-0.5">
                        <span className="text-emerald-400 font-medium">Conclusion:</span>{' '}
                        {conclusion}
                      </p>
                    )}
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#8E8E98] shrink-0" />
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};

interface AccountScreensProps {
  user: UserProfile;
  subView: AccountSubView;
  reportExcerpt: string;
  onSubViewChange: (view: AccountSubView) => void;
  onUserUpdated: (user: UserProfile) => void;
  onSessionsCleared: () => void;
  onSignOut: () => void;
  onAccountDeleted: () => void;
  onOpenPaywall: () => void;
}

export const AccountScreens: React.FC<AccountScreensProps> = ({
  user,
  subView,
  reportExcerpt,
  onSubViewChange,
  onUserUpdated,
  onSessionsCleared,
  onSignOut,
  onAccountDeleted,
  onOpenPaywall,
}) => {
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Delete account state
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirmed, setDeleteConfirmed] = useState(false);

  // Report state
  const [reportCategory, setReportCategory] = useState('Inaccurate advice');
  const [reportDetails, setReportDetails] = useState('');

  // Help search
  const [helpQuery, setHelpQuery] = useState('');

  const initials = user.name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');

  const updatePref = async (patch: Partial<UserProfile['preferences']>) => {
    setErrorMessage(null);
    try {
      const res = await apiClient.updateProfile({ preferences: patch });
      onUserUpdated(res.user);
    } catch (err) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Unable to save setting.');
    }
  };

  const updateIntensity = async (intensity: CoachIntensity) => {
    setErrorMessage(null);
    try {
      const res = await apiClient.updateProfile({ intensity });
      onUserUpdated(res.user);
      setStatusMessage(`Coaching style updated to ${INTENSITY_META[intensity].label}.`);
    } catch (err) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Unable to save coaching style.');
    }
  };

  const handleExportData = async () => {
    setBusy(true);
    setErrorMessage(null);
    try {
      const data = await apiClient.exportAccountData();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `rizz-voice-account-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setStatusMessage('Your data export download has started.');
    } catch (err) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Unable to export data.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAllSessions = async () => {
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await apiClient.deleteAllSessions();
      onSessionsCleared();
      setStatusMessage(`Removed ${res.deletedCount} saved session(s).`);
    } catch (err) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not delete saved sessions.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    if (!deleteConfirmed) {
      setErrorMessage('Confirm that you understand account deletion is permanent.');
      return;
    }
    if (!deletePassword) {
      setErrorMessage('Enter your password to confirm deletion.');
      return;
    }
    setBusy(true);
    try {
      await apiClient.deleteAccount(deletePassword, true);
      onAccountDeleted();
    } catch (err) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not delete account.');
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async () => {
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await restoreAccountPurchases();
      if (res.user) onUserUpdated(res.user);
      setStatusMessage(res.message);
    } finally {
      setBusy(false);
    }
  };

  const handleLifecycleSim = async (
    event: 'cancel_renewal' | 'grace_period' | 'expire' | 'revoke' | 'renew'
  ) => {
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await apiClient.triggerLifecycleEvent(event);
      onUserUpdated(res.user);
      setStatusMessage(`Updated subscription status to: ${res.user.subscription.status.replace('_', ' ')}.`);
    } catch (err) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Unable to update subscription state.');
    } finally {
      setBusy(false);
    }
  };

  const handleSendReport = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMessage(null);
    try {
      await apiClient.submitReport({
        category: reportCategory,
        excerpt: reportExcerpt,
        details: reportDetails,
      });
      setStatusMessage('Thank you. Your report has been logged for review.');
      setReportDetails('');
    } catch (err) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not submit report.');
    } finally {
      setBusy(false);
    }
  };

  const renderSubHeader = (title: string) => (
    <div className="flex items-center justify-between pb-2">
      <button
        type="button"
        onClick={() => {
          setStatusMessage(null);
          setErrorMessage(null);
          onSubViewChange('profile');
        }}
        aria-label="Back to account"
        className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl hover:bg-[#1B1B1F]"
      >
        <ArrowLeft className="w-5 h-5" />
      </button>
      <BrandMark size="sm" />
      <span className="w-[44px]" aria-hidden="true" />
      <span className="sr-only">{title}</span>
    </div>
  );

  // --- SUBSCRIPTION MANAGEMENT ---
  if (subView === 'subscription') {
    const sub = user.subscription;
    const statusLabel =
      sub.status === 'active'
        ? 'Active'
        : sub.status === 'canceled_active'
          ? 'Cancels at period end (Active)'
          : sub.status === 'grace_period'
            ? 'Grace period (Active)'
            : sub.status === 'pending'
              ? 'Payment pending'
              : sub.status === 'expired'
                ? 'Expired'
                : sub.status === 'revoked' || sub.status === 'refunded'
                  ? 'Access ended'
                  : 'No active subscription';

    return (
      <div className="px-5 pt-3 pb-24 lg:pb-10 max-w-lg mx-auto w-full space-y-5">
        {renderSubHeader('Your subscription')}
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Your subscription.</h1>
          <p className="mt-1 text-sm text-[#A1A1AA]">
            Manage your Rizz Voice plan, allowance, and purchases.
          </p>
        </div>

        {statusMessage && (
          <div className="p-3.5 rounded-xl bg-[#1B2620] border border-emerald-500/30 text-sm text-emerald-200">
            {statusMessage}
          </div>
        )}
        {errorMessage && (
          <div role="alert" className="p-3.5 rounded-xl bg-[#3A1618] border border-[#E53935]/40 text-sm text-[#FFD2D0]">
            {errorMessage}
          </div>
        )}

        <div className="p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] flex items-center justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <p className="text-base font-bold text-[#F5F5F5]">
              {sub.productTitle || 'Rizz Voice Subscription'}
            </p>
            <p
              className={`text-xs font-semibold ${
                sub.entitled ? 'text-emerald-400' : 'text-amber-300'
              }`}
            >
              {statusLabel}
            </p>
            {sub.expiresAt && (
              <p className="text-xs text-[#A1A1AA]">
                {sub.autoRenewing ? 'Renews' : 'Access until'}{' '}
                {new Date(sub.expiresAt).toLocaleDateString()}
              </p>
            )}
          </div>
          <CoachAvatar
            variant="portrait"
            expression={sub.entitled ? 'idle' : 'analytical'}
            className="h-[88px] w-[92px] mx-0 shrink-0"
          />
        </div>

        {/* Unlimited session allowance */}
        <div className="p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] space-y-1.5">
          <div className="flex justify-between items-center text-sm">
            <span className="font-semibold text-[#F5F5F5]">Unlimited sessions</span>
            <span className={`text-xs font-medium ${sub.entitled ? 'text-emerald-400' : 'text-[#A1A1AA]'}`}>
              {sub.entitled ? 'Active' : 'Locked'}
            </span>
          </div>
          <p className="text-xs text-[#8E8E98] leading-relaxed">
            Start as many voice coaching and practice sessions as you want—each talk session runs up to 5 minutes max with no daily or hourly limit.
          </p>
        </div>

        <div className="space-y-3">
          {!sub.entitled && (
            <button
              type="button"
              onClick={onOpenPaywall}
              className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold"
            >
              View subscription plans
            </button>
          )}

          <a
            href={getGooglePlaySubscriptionsUrl(sub.planId)}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full min-h-[50px] rounded-xl bg-[#E53935]/15 border border-[#E53935]/50 hover:bg-[#E53935]/25 text-[#F5F5F5] font-semibold inline-flex items-center justify-center gap-2"
          >
            <span>Manage in Google Play</span>
            <ExternalLink className="w-4 h-4" />
          </a>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRestore()}
            className="w-full min-h-[48px] rounded-xl border border-[#34343D] hover:bg-[#1B1B1F] text-[#F5F5F5] font-medium inline-flex items-center justify-center gap-2"
          >
            <RefreshCw className="w-4 h-4" />
            Restore purchases
          </button>
        </div>

        <p className="text-xs text-[#8E8E98] leading-relaxed">
          Subscriptions renew automatically through Google Play unless canceled at least 24 hours before the end of the current billing period. Deleting your Rizz Voice account does not cancel your Google Play subscription.
        </p>

        {/* Explicitly labeled Developer Preview Lifecycle Tester */}
        {sub.provider === 'developer_preview' && (
          <div className="p-4 rounded-2xl bg-[#18181D] border border-[#2C2C35] space-y-2.5 text-xs">
            <p className="font-semibold text-[#D4D4D8]">Developer preview lifecycle checks</p>
            <p className="text-[#8E8E98]">
              Test how the app handles verified Google Play subscription states:
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleLifecycleSim('cancel_renewal')}
                className="px-2.5 py-1.5 rounded-lg border border-[#34343D] hover:bg-[#24242D]"
              >
                Cancel renewal (keep period)
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleLifecycleSim('grace_period')}
                className="px-2.5 py-1.5 rounded-lg border border-[#34343D] hover:bg-[#24242D]"
              >
                Grace period
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleLifecycleSim('expire')}
                className="px-2.5 py-1.5 rounded-lg border border-[#34343D] hover:bg-[#24242D]"
              >
                Expire now
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleLifecycleSim('revoke')}
                className="px-2.5 py-1.5 rounded-lg border border-[#34343D] hover:bg-[#24242D]"
              >
                Revoke
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleLifecycleSim('renew')}
                className="px-2.5 py-1.5 rounded-lg border border-[#34343D] hover:bg-[#24242D]"
              >
                Renew active
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // --- VOICE & ANIMATION ---
  if (subView === 'voice_animation') {
    const toggleRow = (
      title: string,
      subtitle: string,
      checked: boolean,
      onChange: (next: boolean) => void
    ) => (
      <div className="flex items-center justify-between gap-4 py-3.5 border-b border-[#26262E] last:border-b-0">
        <div>
          <p className="font-semibold text-sm text-[#F5F5F5]">{title}</p>
          <p className="text-xs text-[#A1A1AA]">{subtitle}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-label={title}
          onClick={() => onChange(!checked)}
          className={`w-12 h-7 rounded-full p-1 transition-colors shrink-0 ${
            checked ? 'bg-[#E53935]' : 'bg-[#32323C]'
          }`}
        >
          <span
            className={`block w-5 h-5 rounded-full bg-white transition-transform ${
              checked ? 'translate-x-5' : 'translate-x-0'
            }`}
          />
        </button>
      </div>
    );

    return (
      <div className="px-5 pt-3 pb-24 lg:pb-10 max-w-lg mx-auto w-full space-y-5">
        {renderSubHeader('Voice & animation')}
        <h1 className="text-3xl font-bold tracking-tight">Voice &amp; animation</h1>

        <div className="p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] flex items-center gap-4">
          <CoachAvatar
            variant="portrait"
            expression="idle"
            reducedMotion={user.preferences.reducedMotion}
            className="h-[110px] max-w-[110px] mx-0 shrink-0"
          />
          <p className="text-sm text-[#D4D4D8]">
            Choose how your AI coach sounds, displays captions, and animates during conversations.
          </p>
        </div>

        {statusMessage && (
          <div className="p-3 rounded-xl bg-[#1B2620] border border-emerald-500/30 text-xs text-emerald-200">
            {statusMessage}
          </div>
        )}

        <div className="px-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33]">
          {toggleRow(
            'Spoken replies',
            'Hear your coach speak aloud.',
            user.preferences.spokenReplies,
            (v) => void updatePref({ spokenReplies: v })
          )}
          {toggleRow(
            'Captions',
            'Show live text with every reply.',
            user.preferences.captions,
            (v) => void updatePref({ captions: v })
          )}
          {toggleRow(
            'Reduced motion',
            'Use simpler, calmer coach animations.',
            user.preferences.reducedMotion,
            (v) => void updatePref({ reducedMotion: v })
          )}
        </div>

        <div className="p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] space-y-3">
          <p className="text-sm font-semibold text-[#F5F5F5]">Coaching intensity</p>
          <div className="grid grid-cols-1 gap-2">
            {(['supportive', 'straight_talk', 'brutally_honest'] as CoachIntensity[]).map((id) => {
              const active = user.intensity === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => void updateIntensity(id)}
                  className={`px-3.5 py-3 rounded-xl border text-left transition-colors ${
                    active
                      ? 'bg-[#221416] border-[#E53935]'
                      : 'bg-[#141417] border-[#2C2C33] hover:border-[#42424E]'
                  }`}
                >
                  <span className="block text-sm font-semibold text-[#F5F5F5]">
                    {INTENSITY_META[id].label}
                  </span>
                  <span className="block text-xs text-[#A1A1AA]">{INTENSITY_META[id].tagline}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  // --- PRIVACY & DATA ---
  if (subView === 'privacy_data') {
    return (
      <div className="px-5 pt-3 pb-24 lg:pb-10 max-w-lg mx-auto w-full space-y-5">
        {renderSubHeader('Privacy & data')}
        <h1 className="text-3xl font-bold tracking-tight">Privacy &amp; data</h1>
        <PrivateNotes key={user.id} />

        {statusMessage && (
          <div className="p-3.5 rounded-xl bg-[#1B2620] border border-emerald-500/30 text-sm text-emerald-200">
            {statusMessage}
          </div>
        )}
        {errorMessage && (
          <div role="alert" className="p-3.5 rounded-xl bg-[#3A1618] border border-[#E53935]/40 text-sm text-[#FFD2D0]">
            {errorMessage}
          </div>
        )}

        <div className="p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] flex items-center justify-between gap-4">
          <div>
            <p className="font-semibold text-sm text-[#F5F5F5]">Save transcripts</p>
            <p className="text-xs text-[#A1A1AA]">Save conversation transcripts only when enabled.</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={user.preferences.saveTranscripts}
            aria-label="Save transcripts"
            onClick={() => void updatePref({ saveTranscripts: !user.preferences.saveTranscripts })}
            className={`w-12 h-7 rounded-full p-1 transition-colors shrink-0 ${
              user.preferences.saveTranscripts ? 'bg-[#E53935]' : 'bg-[#32323C]'
            }`}
          >
            <span
              className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                user.preferences.saveTranscripts ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        <div className="rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] divide-y divide-[#26262E]">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleExportData()}
            className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-[#222229] transition-colors"
          >
            <div className="flex items-center gap-3">
              <Download className="w-5 h-5 text-[#A1A1AA]" />
              <div>
                <p className="text-sm font-semibold text-[#F5F5F5]">Export my data</p>
                <p className="text-xs text-[#A1A1AA]">Download a JSON copy of your account and sessions.</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-[#8E8E98]" />
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleDeleteAllSessions()}
            className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-[#222229] transition-colors"
          >
            <div className="flex items-center gap-3">
              <Trash2 className="w-5 h-5 text-[#A1A1AA]" />
              <div>
                <p className="text-sm font-semibold text-[#F5F5F5]">Delete saved sessions</p>
                <p className="text-xs text-[#A1A1AA]">Remove all saved transcripts and recaps.</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-[#8E8E98]" />
          </button>
        </div>

        <div className="rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] divide-y divide-[#26262E]">
          <button
            type="button"
            onClick={() => onSubViewChange('privacy_policy')}
            className="w-full p-4 flex items-center justify-between text-left hover:bg-[#222229]"
          >
            <span className="text-sm font-semibold text-[#F5F5F5]">Privacy policy</span>
            <ChevronRight className="w-4 h-4 text-[#8E8E98]" />
          </button>
          <button
            type="button"
            onClick={() => onSubViewChange('terms')}
            className="w-full p-4 flex items-center justify-between text-left hover:bg-[#222229]"
          >
            <span className="text-sm font-semibold text-[#F5F5F5]">Terms of use</span>
            <ChevronRight className="w-4 h-4 text-[#8E8E98]" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => onSubViewChange('delete_account')}
          className="w-full p-4 rounded-2xl bg-[#1B1B1F] border border-[#3A2022] hover:bg-[#251517] flex items-center justify-between text-left"
        >
          <div className="flex items-center gap-3">
            <Trash2 className="w-5 h-5 text-[#E53935]" />
            <div>
              <p className="text-sm font-semibold text-[#FF7A77]">Delete account</p>
              <p className="text-xs text-[#A1A1AA]">Permanently delete your account and saved data.</p>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-[#8E8E98]" />
        </button>
      </div>
    );
  }

  // --- DELETE ACCOUNT ---
  if (subView === 'delete_account') {
    return (
      <div className="px-5 pt-3 pb-24 lg:pb-10 max-w-lg mx-auto w-full space-y-5">
        {renderSubHeader('Delete account')}
        <form onSubmit={handleDeleteAccount} className="space-y-5">
          <CoachAvatar variant="portrait" expression="analytical" className="h-[140px]" />

          <div>
            <h1 className="text-3xl font-bold tracking-tight">Delete your account?</h1>
            <p className="mt-1.5 text-sm text-[#A1A1AA]">
              Your profile and saved sessions will be permanently removed. This cannot be undone.
            </p>
          </div>

          <div className="p-4 rounded-2xl bg-[#1B1B1F] border border-[#32323A] space-y-2">
            <p className="text-xs font-semibold text-[#F5F5F5]">
              Deleting your app account and managing your Google Play subscription are separate actions.
            </p>
            <p className="text-xs text-[#A1A1AA]">
              If you have an active recurring plan, cancel it directly in Google Play so you are not billed again.
            </p>
            <a
              href={getGooglePlaySubscriptionsUrl(user.subscription.planId)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E53935] underline pt-1"
            >
              Manage any active subscription in Google Play
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>

          {errorMessage && (
            <div role="alert" className="p-3.5 rounded-xl bg-[#3A1618] border border-[#E53935]/40 text-sm text-[#FFD2D0]">
              {errorMessage}
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="delete-pass" className="block text-sm font-medium">
              Password
            </label>
            <input
              id="delete-pass"
              type="password"
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              placeholder="Enter your password"
              className="w-full min-h-[48px] px-4 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-[#F5F5F5] focus:outline-none focus:border-[#E53935]"
            />
          </div>

          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={deleteConfirmed}
              onChange={(e) => setDeleteConfirmed(e.target.checked)}
              className="mt-0.5 w-5 h-5 accent-[#E53935]"
            />
            <span className="text-sm text-[#D4D4D8]">
              I understand this will permanently delete my Rizz Voice account and saved data.
            </span>
          </label>

          <div className="space-y-3">
            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] disabled:opacity-50 text-white font-semibold"
            >
              {busy ? 'Deleting...' : 'Delete my account'}
            </button>
            <button
              type="button"
              onClick={() => onSubViewChange('privacy_data')}
              className="w-full min-h-[48px] rounded-xl border border-[#34343D] hover:bg-[#1B1B1F] text-[#F5F5F5] font-medium"
            >
              Keep my account
            </button>
          </div>
        </form>
      </div>
    );
  }

  // --- REPORT RESPONSE ---
  if (subView === 'report') {
    const categories = [
      'Harmful advice',
      'Sexual content',
      'Inaccurate advice',
      'Something else',
    ];
    return (
      <div className="px-5 pt-3 pb-24 lg:pb-10 max-w-lg mx-auto w-full space-y-5">
        {renderSubHeader('Report response')}
        <form onSubmit={handleSendReport} className="space-y-5">
          <div>
            <h1 className="text-3xl font-bold tracking-tight">Report a response.</h1>
            <p className="mt-1 text-sm text-[#A1A1AA]">
              Let us know if a coach response crossed a line or was unhelpful.
            </p>
          </div>

          {reportExcerpt && (
            <blockquote className="p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] text-sm italic text-[#D4D4D8]">
              &ldquo;{reportExcerpt}&rdquo;
            </blockquote>
          )}

          {statusMessage && (
            <div className="p-3.5 rounded-xl bg-[#1B2620] border border-emerald-500/30 text-sm text-emerald-200">
              {statusMessage}
            </div>
          )}
          {errorMessage && (
            <div role="alert" className="p-3.5 rounded-xl bg-[#3A1618] border border-[#E53935]/40 text-sm text-[#FFD2D0]">
              {errorMessage}
            </div>
          )}

          <div className="space-y-2" role="radiogroup" aria-label="Issue category">
            <p className="text-sm font-semibold">What&apos;s the issue?</p>
            <div className="rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] divide-y divide-[#26262E]">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  role="radio"
                  aria-checked={reportCategory === cat}
                  onClick={() => setReportCategory(cat)}
                  className="w-full px-4 py-3.5 flex items-center gap-3 text-left text-sm"
                >
                  <span
                    className={`w-4 h-4 rounded-full border-2 flex items-center justify-center ${
                      reportCategory === cat ? 'border-[#E53935]' : 'border-[#71717A]'
                    }`}
                  >
                    {reportCategory === cat && <span className="w-2 h-2 rounded-full bg-[#E53935]" />}
                  </span>
                  <span>{cat}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="report-details" className="block text-sm font-semibold">
              Add details (optional)
            </label>
            <textarea
              id="report-details"
              rows={3}
              value={reportDetails}
              onChange={(e) => setReportDetails(e.target.value)}
              placeholder="Share a bit more about the issue..."
              className="w-full p-3.5 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-sm text-[#F5F5F5] placeholder-[#71717A] focus:outline-none focus:border-[#E53935]"
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] disabled:opacity-50 text-white font-semibold"
          >
            {busy ? 'Sending...' : 'Send report'}
          </button>
        </form>
      </div>
    );
  }

  // --- HELP SCREEN ---
  if (subView === 'help') {
    const topics = [
      {
        title: 'Microphone & audio',
        body: 'Grant microphone permission when prompted, or switch to keyboard mode anytime inside a session. Speaker mute is separate from microphone capture.',
      },
      {
        title: 'Connection problems',
        body: 'If your connection drops, microphone capture stops automatically. Reconnect and tap Try again—your unsent message stays intact.',
      },
      {
        title: 'Billing & subscriptions',
        body: 'Rizz Voice requires an active Weekly or Monthly subscription through Google Play and gives you unlimited sessions (up to 5 minutes max per talk). Subscriptions renew automatically until canceled in Google Play.',
      },
      {
        title: 'Privacy & account',
        body: 'You can disable transcript saving, export all account data, or permanently delete your account under Privacy & data. Even if a subscription expires, you keep access to your saved data.',
      },
    ].filter(
      (t) =>
        !helpQuery.trim() ||
        t.title.toLowerCase().includes(helpQuery.toLowerCase()) ||
        t.body.toLowerCase().includes(helpQuery.toLowerCase())
    );

    return (
      <div className="px-5 pt-3 pb-24 lg:pb-10 max-w-lg mx-auto w-full space-y-5">
        {renderSubHeader('Help')}
        <div className="grid grid-cols-5 items-center gap-3">
          <div className="col-span-3">
            <h1 className="text-3xl font-bold tracking-tight leading-tight">Need a hand?</h1>
            <p className="mt-1.5 text-sm text-[#A1A1AA]">
              Find answers and get support for Rizz Voice.
            </p>
          </div>
          <div className="col-span-2">
            <CoachAvatar variant="portrait" expression="playful" className="h-[135px]" />
          </div>
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-[#8E8E98] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={helpQuery}
            onChange={(e) => setHelpQuery(e.target.value)}
            placeholder="Search help topics..."
            className="w-full min-h-[46px] pl-10 pr-4 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-sm text-[#F5F5F5]"
          />
        </div>

        <div className="space-y-3">
          {topics.map((t) => (
            <details
              key={t.title}
              className="rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] p-4 group"
            >
              <summary className="font-semibold text-sm text-[#F5F5F5] cursor-pointer list-none flex items-center justify-between">
                <span>{t.title}</span>
                <ChevronRight className="w-4 h-4 text-[#8E8E98] group-open:rotate-90 transition-transform" />
              </summary>
              <p className="mt-2.5 text-xs text-[#A1A1AA] leading-relaxed">{t.body}</p>
            </details>
          ))}
        </div>

        <a
          href="mailto:support@rizzvoice.app?subject=Rizz%20Voice%20Support"
          className="w-full min-h-[50px] rounded-xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold inline-flex items-center justify-center gap-2"
        >
          Contact support
        </a>

        <div className="flex items-center justify-center gap-4 text-xs text-[#A1A1AA]">
          <button type="button" onClick={() => onSubViewChange('privacy_policy')} className="underline">
            Privacy policy
          </button>
          <span aria-hidden="true">·</span>
          <button type="button" onClick={() => onSubViewChange('terms')} className="underline">
            Terms
          </button>
        </div>
      </div>
    );
  }

  // --- PRIVACY POLICY & TERMS ---
  if (subView === 'privacy_policy' || subView === 'terms') {
    const isPrivacy = subView === 'privacy_policy';
    return (
      <div className="px-5 pt-3 pb-24 lg:pb-10 max-w-lg mx-auto w-full space-y-5">
        {renderSubHeader(isPrivacy ? 'Privacy policy' : 'Terms of use')}
        <div>
          <h1 className="text-3xl font-bold tracking-tight">
            {isPrivacy ? 'Privacy policy' : 'Terms of use'}
          </h1>
          <p className="mt-1 text-xs text-[#8E8E98]">Rizz Voice · Terms &amp; Policies</p>
        </div>

        <div className="space-y-4 text-sm text-[#D4D4D8] leading-relaxed">
          {isPrivacy ? (
            <>
              <section className="space-y-1">
                <h2 className="font-semibold text-[#F5F5F5]">Your information</h2>
                <p>
                  We collect basic account details such as your name and email address to create and manage your Rizz Voice account and bind your subscription entitlement.
                </p>
              </section>
              <section className="space-y-1">
                <h2 className="font-semibold text-[#F5F5F5]">Voice conversations</h2>
                <p>
                  Your spoken audio is processed by AI strictly to power real-time voice coaching and transcription. Raw audio is not retained longer than needed to deliver your reply.
                </p>
              </section>
              <section className="space-y-1">
                <h2 className="font-semibold text-[#F5F5F5]">Saved transcripts</h2>
                <p>
                  You choose whether to save conversation transcripts under Privacy &amp; data. You can view, export, or delete saved sessions at any time, even if your subscription expires.
                </p>
              </section>
              <section className="space-y-1">
                <h2 className="font-semibold text-[#F5F5F5]">Your choices</h2>
                <p>
                  You can revoke microphone permissions on your device, export your data, or permanently delete your account inside account settings.
                </p>
              </section>
            </>
          ) : (
            <>
              <section className="space-y-1">
                <h2 className="font-semibold text-[#F5F5F5]">AI coaching</h2>
                <p>
                  Rizz Voice provides AI-generated conversation coaching and fictional roleplay. AI guidance can be imperfect and does not guarantee dating or romantic outcomes.
                </p>
              </section>
              <section className="space-y-1">
                <h2 className="font-semibold text-[#F5F5F5]">Respectful use</h2>
                <p>
                  Use Rizz Voice respectfully and lawfully. Harassment, coercion, manipulation, or crossing consent boundaries is never supported.
                </p>
              </section>
              <section className="space-y-1">
                <h2 className="font-semibold text-[#F5F5F5]">Subscriptions</h2>
                <p>
                  An active paid subscription is required before AI coaching begins. Paid plans include unlimited sessions (up to 5 minutes max per talk) and renew automatically in Google Play until canceled.
                </p>
              </section>
            </>
          )}
        </div>
      </div>
    );
  }

  // --- MAIN YOU (PROFILE) SCREEN ---
  return (
    <div className="px-5 pt-4 pb-24 lg:pb-10 max-w-2xl mx-auto w-full space-y-5">
      <h1 className="text-3xl font-bold tracking-tight">You</h1>

      <div className="flex items-center gap-4 p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33]">
        <span className="w-12 h-12 rounded-xl bg-[#E53935] text-white font-bold text-lg inline-flex items-center justify-center shrink-0">
          {initials || 'RV'}
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-bold text-lg text-[#F5F5F5] truncate">{user.name}</p>
          <p className="text-sm text-[#A1A1AA] truncate">{user.email}</p>
        </div>
      </div>

      {/* Actual Subscription Status Row (NEVER says "Free plan"!) */}
      <button
        type="button"
        onClick={() => onSubViewChange('subscription')}
        className="w-full p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] hover:border-[#E53935]/70 flex items-center justify-between gap-3 text-left transition-colors"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <CreditCard className="w-5 h-5 text-[#E53935] shrink-0" />
          <div className="min-w-0">
            <p className="font-semibold text-base text-[#F5F5F5]">
              {user.subscription.entitled
                ? user.subscription.productTitle || 'Rizz Voice Subscription'
                : 'Subscription required'}
            </p>
            <p className="text-xs text-[#A1A1AA]">
              {user.subscription.entitled
                ? `Unlimited sessions · 5 min max per talk · ${
                    user.subscription.status === 'canceled_active'
                      ? 'Cancels at period end'
                      : 'Active'
                  }`
                : 'Subscribe to unlock live voice and conversation coaching'}
            </p>
          </div>
        </div>
        <ChevronRight className="w-4 h-4 text-[#8E8E98] shrink-0" />
      </button>

      {/* Settings List */}
      <div className="rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] divide-y divide-[#26262E]">
        <button
          type="button"
          onClick={() => onSubViewChange('voice_animation')}
          className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-[#222229]"
        >
          <div className="flex items-center gap-3.5">
            <Sliders className="w-5 h-5 text-[#A1A1AA]" />
            <div>
              <p className="text-sm font-semibold text-[#F5F5F5]">Coaching intensity</p>
              <p className="text-xs text-[#A1A1AA]">{INTENSITY_META[user.intensity].label}</p>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-[#8E8E98]" />
        </button>

        <button
          type="button"
          onClick={() => onSubViewChange('voice_animation')}
          className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-[#222229]"
        >
          <div className="flex items-center gap-3.5">
            <Mic className="w-5 h-5 text-[#A1A1AA]" />
            <p className="text-sm font-semibold text-[#F5F5F5]">Voice &amp; animation</p>
          </div>
          <ChevronRight className="w-4 h-4 text-[#8E8E98]" />
        </button>

        <button
          type="button"
          onClick={() => onSubViewChange('privacy_data')}
          className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-[#222229]"
        >
          <div className="flex items-center gap-3.5">
            <Shield className="w-5 h-5 text-[#A1A1AA]" />
            <p className="text-sm font-semibold text-[#F5F5F5]">Privacy &amp; data</p>
          </div>
          <ChevronRight className="w-4 h-4 text-[#8E8E98]" />
        </button>

        <button
          type="button"
          onClick={() => onSubViewChange('subscription')}
          className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-[#222229]"
        >
          <div className="flex items-center gap-3.5">
            <CreditCard className="w-5 h-5 text-[#A1A1AA]" />
            <p className="text-sm font-semibold text-[#F5F5F5]">Subscription</p>
          </div>
          <ChevronRight className="w-4 h-4 text-[#8E8E98]" />
        </button>

        <button
          type="button"
          onClick={() => onSubViewChange('report')}
          className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-[#222229]"
        >
          <div className="flex items-center gap-3.5">
            <Flag className="w-5 h-5 text-[#A1A1AA]" />
            <p className="text-sm font-semibold text-[#F5F5F5]">Report an issue</p>
          </div>
          <ChevronRight className="w-4 h-4 text-[#8E8E98]" />
        </button>

        <button
          type="button"
          onClick={() => onSubViewChange('help')}
          className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-[#222229]"
        >
          <div className="flex items-center gap-3.5">
            <HelpCircle className="w-5 h-5 text-[#A1A1AA]" />
            <p className="text-sm font-semibold text-[#F5F5F5]">Help</p>
          </div>
          <ChevronRight className="w-4 h-4 text-[#8E8E98]" />
        </button>
      </div>

      <button
        type="button"
        onClick={onSignOut}
        className="w-full min-h-[50px] rounded-2xl border border-[#34343D] hover:bg-[#1B1B1F] text-[#F5F5F5] font-medium inline-flex items-center justify-center gap-2"
      >
        <LogOut className="w-4 h-4" />
        Sign out
      </button>
    </div>
  );
};
