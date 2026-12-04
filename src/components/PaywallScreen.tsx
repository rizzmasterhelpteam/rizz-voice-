import React, { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, HelpCircle, RefreshCw, AlertCircle, Clock } from 'lucide-react';
import type { BillingCatalogResponse, BillingPlanId, UserProfile } from '../types';
import {
  executeSubscriptionPurchase,
  loadBillingCatalog,
  restoreAccountPurchases,
} from '../lib/billing';
import { getOnboardingGoal, INTENSITY_META } from '../lib/policy';
import { BrandMark } from './BrandMark';
import { CoachAvatar } from './CoachAvatar';

interface PaywallScreenProps {
  user: UserProfile;
  onSubscribed: (user: UserProfile) => void;
  onUserUpdated: (user: UserProfile) => void;
  onBack: () => void;
  onOpenAccountHelp: () => void;
  onOpenLegal: (doc: 'terms' | 'privacy') => void;
}

export const PaywallScreen: React.FC<PaywallScreenProps> = ({
  user,
  onSubscribed,
  onUserUpdated,
  onBack,
  onOpenAccountHelp,
  onOpenLegal,
}) => {
  const [catalog, setCatalog] = useState<BillingCatalogResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  // Monthly selected by default per spec
  const [selectedPlan, setSelectedPlan] = useState<BillingPlanId>('rizz_voice_monthly');
  const [submitting, setSubmitting] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{
    tone: 'error' | 'pending' | 'info';
    text: string;
  } | null>(
    user.subscription.status === 'pending'
      ? {
          tone: 'pending',
          text: 'Your Google Play purchase is pending confirmation. Coaching unlocks once payment completes.',
        }
      : null
  );

  const firstName = user.name.trim().split(/\s+/)[0] || '';
  const intensityLabel = (INTENSITY_META[user.intensity] ?? INTENSITY_META.straight_talk).label;
  const personalizedGoal = user.onboardingProfile?.goal
    ? getOnboardingGoal(user.onboardingProfile.goal)
    : null;

  const fetchCatalog = async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const data = await loadBillingCatalog();
      setCatalog(data);
    } catch {
      setCatalogError('Unable to load subscription pricing from Google Play right now.');
    } finally {
      setCatalogLoading(false);
    }
  };

  useEffect(() => {
    void fetchCatalog();
  }, []);

  const selectedProduct = catalog?.products.find((p) => p.productId === selectedPlan) ?? null;

  const handlePurchase = async (simulatedState?: 'purchased' | 'pending' | 'canceled') => {
    if (submitting || restoring || !catalog) return;
    setSubmitting(true);
    setStatusBanner(null);

    try {
      const outcome = await executeSubscriptionPurchase({
        planId: selectedPlan,
        userId: user.id,
        billingMode: catalog.billingMode,
        simulatedState,
      });

      if (outcome.status === 'activated') {
        onSubscribed(outcome.user);
        return;
      }

      if (outcome.status === 'pending') {
        onUserUpdated(outcome.user);
        setStatusBanner({ tone: 'pending', text: outcome.message });
      } else if (outcome.status === 'canceled') {
        setStatusBanner({ tone: 'info', text: outcome.message });
      } else {
        setStatusBanner({ tone: 'error', text: outcome.message });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRestore = async () => {
    if (restoring || submitting) return;
    setRestoring(true);
    setStatusBanner(null);
    try {
      const res = await restoreAccountPurchases();
      if (res.user) {
        onUserUpdated(res.user);
      }
      if (res.restored && res.user?.subscription.entitled) {
        onSubscribed(res.user);
      } else {
        setStatusBanner({ tone: 'info', text: res.message });
      }
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#111113] text-[#F5F5F5] flex flex-col relative overflow-x-hidden">
      {/* Subtle burgundy ambient header glow matching the standalone paywall reference */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-1/2 -translate-x-1/2 w-[540px] h-[340px] rounded-full blur-3xl opacity-75"
        style={{
          background:
            'radial-gradient(circle at 50% 42%, rgba(145, 22, 30, 0.42) 0%, rgba(72, 12, 18, 0.16) 52%, rgba(17, 17, 19, 0) 76%)',
        }}
      />

      {/* Top Bar: Back (never grants coaching access), Rizz Voice mark, accessible Account/Help */}
      <header className="relative z-10 flex items-center justify-between px-4 py-3 pt-safe max-w-5xl mx-auto w-full">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to onboarding or account"
          className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl text-[#F5F5F5] hover:bg-[#1E1E24] focus-visible:outline-2 focus-visible:outline-[#E53935]"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>

        <BrandMark size="md" />

        <button
          type="button"
          onClick={onOpenAccountHelp}
          aria-label="Account settings and help"
          className="min-w-[44px] min-h-[44px] px-2.5 inline-flex items-center justify-center gap-1.5 rounded-xl text-xs font-medium text-[#D4D4D8] hover:bg-[#1E1E24] focus-visible:outline-2 focus-visible:outline-[#E53935]"
        >
          <HelpCircle className="w-4 h-4" />
          <span className="hidden sm:inline">Account</span>
        </button>
      </header>

      <main className="relative z-10 flex-1 flex items-center justify-center px-5 pb-6 pt-0">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-12 items-center">
          {/* Coach Visual Column */}
          <div className="lg:col-span-5 flex flex-col items-center">
            <CoachAvatar
              variant="hero"
              expression="idle"
              reducedMotion={user.preferences.reducedMotion}
              showBurgundyGlow
              showSideWaveforms
              className="h-[154px] sm:h-[215px] lg:h-[360px] max-w-[240px] lg:max-w-[300px]"
            />
          </div>

          {/* Subscription Offer Column */}
          <div className="lg:col-span-7 max-w-md mx-auto lg:mx-0 w-full">
            <div className="text-center lg:text-left">
              <h1 className="text-[28px] sm:text-4xl font-bold tracking-tight leading-[1.06]">
                <span className="block text-[#F5F5F5]">Stop overthinking.</span>
                <span className="block text-[#E53935]">Start talking.</span>
              </h1>
              <p className="mt-1 text-xs sm:text-base text-[#D4D4D8]">
                {personalizedGoal && firstName
                  ? `${firstName}, your ${intensityLabel} coach is ready for ${personalizedGoal.shortLabel}.`
                  : 'A coach who listens. Feedback you can use.'}
              </p>
            </div>

            {/* Benefits */}
            <ul className="mt-3 space-y-1.5 text-sm sm:text-base font-medium text-[#F5F5F5]">
              {[
                'Real-time live voice coaching',
                personalizedGoal
                  ? `Tailored drills for ${personalizedGoal.shortLabel}`
                  : 'Practice real conversations',
                `${intensityLabel} · Better next attempts`,
              ].map((benefit) => (
                <li key={benefit} className="flex items-center gap-2.5">
                  <span className="w-5 h-5 rounded-md bg-[#E53935] inline-flex items-center justify-center shrink-0">
                    <Check className="w-3.5 h-3.5 text-white stroke-[3]" />
                  </span>
                  <span>{benefit}</span>
                </li>
              ))}
            </ul>

            <p className="mt-2 text-xs text-[#A1A1AA]">
              Unlimited sessions · Up to 5 min max per talk.
            </p>

            {/* Status / Error / Pending Banner */}
            {statusBanner && (
              <div
                role="alert"
                className={`mt-3 p-3 rounded-xl border text-xs sm:text-sm flex items-start gap-2.5 ${
                  statusBanner.tone === 'error'
                    ? 'bg-[#3A1618] border-[#E53935]/50 text-[#FFD2D0]'
                    : statusBanner.tone === 'pending'
                      ? 'bg-[#2C2414] border-amber-500/40 text-amber-200'
                      : 'bg-[#1D1D23] border-[#34343D] text-[#E4E4E7]'
                }`}
              >
                {statusBanner.tone === 'pending' ? (
                  <Clock className="w-4 h-4 mt-0.5 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                )}
                <span>{statusBanner.text}</span>
              </div>
            )}

            {/* Plan Options */}
            <div className="mt-3.5 space-y-2.5" role="radiogroup" aria-label="Subscription plans">
              {catalogLoading ? (
                <div className="p-3.5 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] text-sm text-[#A1A1AA] text-center">
                  Loading subscription prices from Google Play...
                </div>
              ) : catalogError || !catalog ? (
                <div className="p-3.5 rounded-2xl bg-[#1B1B1F] border border-[#32323A] text-sm text-[#D4D4D8] space-y-2.5">
                  <p>{catalogError || 'Store pricing is currently unavailable.'}</p>
                  <button
                    type="button"
                    onClick={() => void fetchCatalog()}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-[#3B3B45] hover:bg-[#25252C] text-xs font-semibold"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Retry pricing
                  </button>
                </div>
              ) : (
                catalog.products.map((plan) => {
                  const selected = selectedPlan === plan.productId;
                  return (
                    <button
                      key={plan.productId}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setSelectedPlan(plan.productId)}
                      className={`w-full px-4 py-3 rounded-2xl border text-left flex items-center justify-between gap-3 min-h-[60px] transition-colors ${
                        selected
                          ? 'bg-[#221416] border-[#E53935]'
                          : 'bg-[#1B1B1F] border-[#32323A] hover:border-[#464652]'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                            selected ? 'border-[#E53935]' : 'border-[#71717A]'
                          }`}
                        >
                          {selected && <span className="w-2.5 h-2.5 rounded-full bg-[#E53935]" />}
                        </span>
                        <div className="min-w-0">
                          <span className="block font-bold text-base text-[#F5F5F5]">
                            {plan.title}
                          </span>
                          <span className="block text-xs text-[#A1A1AA]">
                            {plan.billingPeriod === 'monthly'
                              ? 'Billed monthly'
                              : 'Billed weekly'}
                          </span>
                        </div>
                      </div>

                      <div className="text-right shrink-0 tabular-nums">
                        {plan.priceAvailable && plan.localizedPrice ? (
                          <span className="text-sm sm:text-base font-semibold text-[#F5F5F5] whitespace-nowrap">
                            {plan.localizedPrice} / {plan.periodLabel}
                          </span>
                        ) : (
                          <span className="text-xs text-[#A1A1AA]">
                            Price unavailable
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            {/* Selected recurring charge disclosure */}
            {selectedProduct && selectedProduct.priceAvailable && selectedProduct.localizedPrice && (
              <p className="mt-2.5 text-center text-xs text-[#D4D4D8] tabular-nums">
                {selectedProduct.title}: {selectedProduct.localizedPrice} / {selectedProduct.periodLabel} · Unlimited sessions
              </p>
            )}

            {/* Primary Purchase CTA */}
            <button
              type="button"
              disabled={
                submitting ||
                restoring ||
                catalogLoading ||
                !catalog ||
                catalog.billingMode === 'store_unavailable' ||
                !selectedProduct?.priceAvailable
              }
              onClick={() => void handlePurchase('purchased')}
              className="mt-3 w-full min-h-[52px] rounded-2xl bg-[#E53935] hover:bg-[#F04540] disabled:opacity-45 disabled:cursor-not-allowed active:scale-[0.99] text-white font-bold text-lg inline-flex items-center justify-center gap-2 transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E53935]"
            >
              <span>{submitting ? 'Verifying subscription...' : 'Start coaching'}</span>
              {!submitting && <ArrowRight className="w-5 h-5" />}
            </button>

            <div className="mt-2.5 text-center space-y-0.5">
              <p className="text-xs sm:text-sm font-semibold text-[#F5F5F5]">
                Subscription required to start coaching.
              </p>
              <p className="text-xs text-[#A1A1AA]">
                Renews automatically. Cancel in Google Play.
              </p>
            </div>

            {/* Footer links */}
            <div className="mt-2 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-xs text-[#D4D4D8]">
              <button
                type="button"
                disabled={restoring || submitting}
                onClick={() => void handleRestore()}
                className="underline hover:text-white min-h-[36px] px-1 whitespace-nowrap"
              >
                {restoring ? 'Restoring...' : 'Restore purchases'}
              </button>
              <span aria-hidden="true" className="text-[#52525E]">|</span>
              <button
                type="button"
                onClick={() => onOpenLegal('terms')}
                className="underline hover:text-white min-h-[36px] px-1 whitespace-nowrap"
              >
                Terms
              </button>
              <span aria-hidden="true" className="text-[#52525E]">|</span>
              <button
                type="button"
                onClick={() => onOpenLegal('privacy')}
                className="underline hover:text-white min-h-[36px] px-1 whitespace-nowrap"
              >
                Privacy
              </button>
              <span aria-hidden="true" className="text-[#52525E]">|</span>
              <button
                type="button"
                onClick={onOpenAccountHelp}
                className="underline hover:text-white min-h-[36px] px-1 whitespace-nowrap"
              >
                Account
              </button>
            </div>

            {/* Explicit Developer Preview notice (never rendered in production Google Play builds) */}
            {catalog?.billingMode === 'developer_preview' && (
              <div className="mt-5 p-3 rounded-xl bg-[#19191E] border border-[#2C2C35] text-xs text-[#A1A1AA] space-y-2">
                <p className="font-medium text-[#D4D4D8]">
                  Developer preview billing environment
                </p>
                <p>{catalog.developerPreviewNotice}</p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handlePurchase('pending')}
                    className="px-2.5 py-1.5 rounded-lg border border-[#34343D] hover:bg-[#23232B] text-[#D4D4D8]"
                  >
                    Test pending state
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handlePurchase('canceled')}
                    className="px-2.5 py-1.5 rounded-lg border border-[#34343D] hover:bg-[#23232B] text-[#D4D4D8]"
                  >
                    Test canceled purchase
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
};
