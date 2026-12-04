import React, { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Compass,
  Eye,
  EyeOff,
  Flame,
  Heart,
  Lock,
  Mail,
  MessageCircle,
  Mic,
  RefreshCw,
  Shield,
  Sparkles,
  Target,
  User,
} from 'lucide-react';
import type {
  CoachIntensity,
  OnboardingFrictionId,
  OnboardingGoalId,
  UserProfile,
} from '../types';
import {
  getOnboardingFriction,
  getOnboardingGoal,
  getPersonalizedStylePreview,
  INTENSITY_META,
  ONBOARDING_FRICTIONS,
  ONBOARDING_GOALS,
} from '../lib/policy';
import { apiClient, ApiError } from '../lib/client';
import { loadLastEmail, saveLastEmail } from '../lib/cache';
import { BrandMark } from './BrandMark';
import { CoachAvatar } from './CoachAvatar';

export type AuthStep =
  | 'welcome'
  | 'age'
  | 'signin'
  | 'signup'
  | 'forgot'
  | 'verify_email'
  | 'update_password'
  | 'goal'
  | 'friction'
  | 'intensity'
  | 'plan_ready';

interface AuthScreensProps {
  step: AuthStep;
  authNotice?: string | null;
  onStepChange: (step: AuthStep) => void;
  currentUser: UserProfile | null;
  onAuthenticated: (user: UserProfile, nextStep?: AuthStep) => void;
  onIntensityDone: (user: UserProfile) => void;
  onOpenLegal: (doc: 'privacy' | 'terms') => void;
}

export const AuthScreens: React.FC<AuthScreensProps> = ({
  step,
  authNotice,
  onStepChange,
  currentUser,
  onAuthenticated,
  onIntensityDone,
  onOpenLegal,
}) => {
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState(() => loadLastEmail());
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [selectedGoal, setSelectedGoal] = useState<OnboardingGoalId>(
    currentUser?.onboardingProfile?.goal ?? 'start_conversations'
  );
  const [selectedFriction, setSelectedFriction] = useState<OnboardingFrictionId>(
    currentUser?.onboardingProfile?.friction ?? 'overthinking'
  );
  const [selectedIntensity, setSelectedIntensity] = useState<CoachIntensity>(
    currentUser?.intensity ?? 'straight_talk'
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(authNotice ?? null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const firstName =
    (currentUser?.name || name || '').trim().split(/\s+/)[0] || '';

  const clearFeedback = () => {
    setError(null);
    setInfoMessage(null);
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!email.trim() || !password) {
      setError('Enter your email and password.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiClient.signIn({ email: email.trim(), password });
      saveLastEmail(email.trim());
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in right now.');
    } finally {
      setLoading(false);
    }
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!name.trim()) {
      setError('Enter your name.');
      return;
    }
    if (!email.trim() || !email.includes('@')) {
      setError('Enter a valid email address.');
      return;
    }
    if (password.length < 8) {
      setError('Create a password with at least 8 characters.');
      return;
    }
    if (!termsAccepted) {
      setError('You must agree to the Terms and Privacy Policy.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiClient.signUp({
        name: name.trim(),
        email: email.trim(),
        password,
        adultConfirmed: false,
        termsAccepted: true,
        intensity: selectedIntensity,
      });
      saveLastEmail(email.trim());
      if (res.user) onAuthenticated(res.user);
      else onStepChange('verify_email');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create account.');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!email.trim() || !email.includes('@')) {
      setError('Enter the email linked to your account.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiClient.forgotPassword(email.trim());
      setInfoMessage(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to send reset link.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyEmail = async () => {
    clearFeedback();
    setLoading(true);
    try {
      if (!password) {
        onStepChange('signin');
        return;
      }
      const res = await apiClient.signIn({ email: email.trim(), password });
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not confirm email verification.');
    } finally {
      setLoading(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      await apiClient.updatePassword(password);
      setInfoMessage('Password updated.');
      setPassword('');
      setConfirmPassword('');
      onStepChange('signin');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update password.');
    } finally {
      setLoading(false);
    }
  };

  const handleCompleteOnboarding = async () => {
    clearFeedback();
    setLoading(true);
    try {
      const res = await apiClient.updateProfile({
        intensity: selectedIntensity,
        onboardingCompleted: true,
        onboardingProfile: {
          goal: selectedGoal,
          friction: selectedFriction,
        },
      });
      onIntensityDone(res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save your coaching profile.');
    } finally {
      setLoading(false);
    }
  };

  const renderOnboardingProgress = (currentIndex: 1 | 2 | 3 | 4) => (
    <div className="space-y-1.5" aria-label={`Step ${currentIndex} of 4`}>
      <div className="flex items-center justify-between text-xs text-[#8E8E98]">
        <span>Personalizing your coach</span>
        <span className="tabular-nums font-medium text-[#D4D4D8]">{currentIndex} of 4</span>
      </div>
      <div className="grid grid-cols-4 gap-1.5">
        {[1, 2, 3, 4].map((idx) => (
          <div
            key={idx}
            className={`h-1.5 rounded-full transition-colors ${
              idx <= currentIndex ? 'bg-[#E53935]' : 'bg-[#26262E]'
            }`}
          />
        ))}
      </div>
    </div>
  );

  const renderBackHeader = (target: AuthStep) => (
    <header className="flex items-center justify-between px-4 py-3 pt-safe max-w-5xl mx-auto w-full">
      <button
        type="button"
        onClick={() => {
          clearFeedback();
          onStepChange(target);
        }}
        aria-label="Go back"
        className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl text-[#F5F5F5] hover:bg-[#1E1E24] focus-visible:outline-2 focus-visible:outline-[#E53935]"
      >
        <ArrowLeft className="w-5 h-5" />
      </button>
      <BrandMark size="md" />
      <span className="w-[44px]" aria-hidden="true" />
    </header>
  );

  // 1. WELCOME SCREEN
  if (step === 'welcome') {
    return (
      <div className="min-h-screen bg-[#111113] text-[#F5F5F5] flex flex-col">
        <header className="flex items-center justify-center lg:justify-between px-6 py-4 pt-safe max-w-6xl mx-auto w-full">
          <BrandMark size="md" />
          <div className="hidden lg:flex items-center gap-6 text-sm text-[#A1A1AA]">
            <button
              type="button"
              onClick={() => onOpenLegal('terms')}
              className="hover:text-[#F5F5F5] transition-colors"
            >
              Terms
            </button>
            <button
              type="button"
              onClick={() => onOpenLegal('privacy')}
              className="hover:text-[#F5F5F5] transition-colors"
            >
              Privacy
            </button>
            <button
              type="button"
              onClick={() => onStepChange('signin')}
              className="px-4 py-2 rounded-xl border border-[#2C2C33] text-[#F5F5F5] hover:bg-[#1B1B1F] transition-colors"
            >
              Sign in
            </button>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center px-5 pb-10">
          <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-2 gap-10 lg:gap-14 items-center">
            <div className="flex flex-col items-center justify-center">
              <CoachAvatar
                variant="hero"
                expression="idle"
                showBurgundyGlow
                className="h-[260px] lg:h-[380px] max-w-[340px]"
              />
            </div>

            <div className="flex flex-col items-center lg:items-start text-center lg:text-left max-w-md mx-auto lg:mx-0 w-full">
              <h1 className="text-4xl sm:text-5xl font-bold tracking-tight leading-[1.08] text-[#F5F5F5]">
                Say it better.
                <br />
                Hear the truth.
              </h1>
              <p className="mt-4 text-base sm:text-lg text-[#A1A1AA] leading-relaxed">
                Your AI conversation coach for dating confidence, respectful flirting, boundaries, and real-time voice practice.
              </p>

              <div className="mt-8 w-full space-y-3">
                <button
                  type="button"
                  onClick={() => {
                    clearFeedback();
                    onStepChange('age');
                  }}
                  className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] active:scale-[0.99] text-white font-semibold text-base transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E53935]"
                >
                  Get started
                </button>
                <button
                  type="button"
                  onClick={() => {
                    clearFeedback();
                    onStepChange('signin');
                  }}
                  className="w-full min-h-[52px] rounded-xl bg-transparent border border-[#34343D] hover:bg-[#1B1B1F] text-[#F5F5F5] font-medium text-base transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E53935]"
                >
                  I have an account
                </button>
              </div>

              <p className="mt-6 text-xs text-[#8E8E98]">
                AI coaching · Subscription required to start coaching
              </p>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // 2. TERMS & POLICIES CONSENT
  if (step === 'age') {
    return (
      <div className="min-h-screen bg-[#111113] text-[#F5F5F5] flex flex-col">
        {renderBackHeader('welcome')}
        <main className="flex-1 flex items-center justify-center px-5 pb-10">
          <div className="w-full max-w-md space-y-6">
            <div>
              <h1 className="text-3xl sm:text-4xl font-bold tracking-tight leading-tight">
                A little honesty first.
              </h1>
              <p className="mt-2 text-[#A1A1AA]">
                Review and accept our terms and policies to continue.
              </p>
            </div>

            <div className="rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] pt-4 px-4 overflow-hidden">
              <CoachAvatar variant="portrait" expression="idle" className="h-[190px]" />
            </div>

            <label className="flex items-start gap-3 cursor-pointer select-none min-h-[44px] py-1">
              <input
                type="checkbox"
                checked={termsAccepted}
                onChange={(e) => setTermsAccepted(e.target.checked)}
                className="mt-0.5 w-5 h-5 rounded accent-[#E53935] cursor-pointer shrink-0"
              />
              <span className="text-sm text-[#F5F5F5] leading-relaxed">
                I agree to the{' '}
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpenLegal('terms');
                  }}
                  className="underline text-[#F5F5F5] hover:text-[#E53935]"
                >
                  Terms
                </button>{' '}
                and{' '}
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpenLegal('privacy');
                  }}
                  className="underline text-[#F5F5F5] hover:text-[#E53935]"
                >
                  Privacy Policy
                </button>
                .
              </span>
            </label>

            <button
              type="button"
              disabled={!termsAccepted}
              onClick={() => {
                onStepChange('signup');
              }}
              className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold text-base transition-colors"
            >
              Continue
            </button>
          </div>
        </main>
      </div>
    );
  }

  // 3. SIGN IN
  if (step === 'signin') {
    return (
      <div className="min-h-screen bg-[#111113] text-[#F5F5F5] flex flex-col">
        {renderBackHeader('welcome')}
        <main className="flex-1 flex items-center justify-center px-5 pb-10">
          <form onSubmit={handleSignIn} className="w-full max-w-md space-y-5">
            <div>
              <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">Welcome back.</h1>
              <p className="mt-2 text-[#A1A1AA]">
                Sign in to continue your conversations and practice.
              </p>
            </div>

            {error && (
              <div role="alert" className="p-3.5 rounded-xl bg-[#3A1618] border border-[#E53935]/40 text-sm text-[#FFD2D0]">
                {error}
              </div>
            )}
            {infoMessage && (
              <div className="p-3.5 rounded-xl bg-[#1B2620] border border-emerald-500/30 text-sm text-emerald-200">
                {infoMessage}
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="signin-email" className="block text-sm font-medium text-[#F5F5F5]">
                Email
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#8E8E98] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="signin-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Enter your email"
                  className="w-full min-h-[48px] pl-10 pr-4 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-[#F5F5F5] placeholder-[#71717A] focus:outline-none focus:border-[#E53935]"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="signin-password" className="block text-sm font-medium text-[#F5F5F5]">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#8E8E98] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="signin-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full min-h-[48px] pl-10 pr-12 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-[#F5F5F5] placeholder-[#71717A] focus:outline-none focus:border-[#E53935]"
                />
                <button
                  type="button"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[40px] min-h-[40px] inline-flex items-center justify-center text-[#A1A1AA] hover:text-[#F5F5F5]"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => {
                    clearFeedback();
                    onStepChange('forgot');
                  }}
                  className="text-xs underline text-[#A1A1AA] hover:text-[#F5F5F5] min-h-[36px] inline-flex items-center"
                >
                  Forgot password?
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] disabled:opacity-50 text-white font-semibold text-base transition-colors"
            >
              {loading ? 'Signing in...' : 'Sign in'}
            </button>

            <p className="text-center text-sm text-[#A1A1AA]">
              Don&apos;t have an account?{' '}
              <button
                type="button"
                onClick={() => {
                  clearFeedback();
                  onStepChange('age');
                }}
                className="underline font-semibold text-[#F5F5F5] hover:text-[#E53935]"
              >
                Create account
              </button>
            </p>
          </form>
        </main>
      </div>
    );
  }

  // 4. CREATE ACCOUNT
  if (step === 'signup') {
    return (
      <div className="min-h-screen bg-[#111113] text-[#F5F5F5] flex flex-col">
        {renderBackHeader('age')}
        <main className="flex-1 flex items-center justify-center px-5 pb-10">
          <form onSubmit={handleSignUp} className="w-full max-w-md space-y-4">
            <div>
              <h1 className="text-3xl sm:text-4xl font-bold tracking-tight leading-tight">
                Let&apos;s get you talking.
              </h1>
              <p className="mt-2 text-[#A1A1AA]">
                Create your account to start practicing with your AI coach.
              </p>
            </div>

            {error && (
              <div role="alert" className="p-3.5 rounded-xl bg-[#3A1618] border border-[#E53935]/40 text-sm text-[#FFD2D0]">
                {error}
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="signup-name" className="block text-sm font-medium">
                Name
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-[#8E8E98] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="signup-name"
                  type="text"
                  autoComplete="given-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your name"
                  className="w-full min-h-[48px] pl-10 pr-4 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-[#F5F5F5] placeholder-[#71717A] focus:outline-none focus:border-[#E53935]"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="signup-email" className="block text-sm font-medium">
                Email
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#8E8E98] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="signup-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Enter your email"
                  className="w-full min-h-[48px] pl-10 pr-4 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-[#F5F5F5] placeholder-[#71717A] focus:outline-none focus:border-[#E53935]"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="signup-password" className="block text-sm font-medium">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#8E8E98] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="signup-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Create a password (8+ characters)"
                  className="w-full min-h-[48px] pl-10 pr-12 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-[#F5F5F5] placeholder-[#71717A] focus:outline-none focus:border-[#E53935]"
                />
                <button
                  type="button"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[40px] min-h-[40px] inline-flex items-center justify-center text-[#A1A1AA] hover:text-[#F5F5F5]"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <label className="flex items-start gap-3 cursor-pointer select-none min-h-[44px] py-1">
              <input
                type="checkbox"
                checked={termsAccepted}
                onChange={(e) => setTermsAccepted(e.target.checked)}
                className="mt-0.5 w-5 h-5 rounded accent-[#E53935] cursor-pointer shrink-0"
              />
              <span className="text-sm text-[#D4D4D8]">
                I agree to the{' '}
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpenLegal('terms');
                  }}
                  className="underline text-[#F5F5F5] hover:text-[#E53935]"
                >
                  Terms
                </button>{' '}
                and{' '}
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpenLegal('privacy');
                  }}
                  className="underline text-[#F5F5F5] hover:text-[#E53935]"
                >
                  Privacy Policy
                </button>
                .
              </span>
            </label>

            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] disabled:opacity-50 text-white font-semibold text-base transition-colors"
            >
              {loading ? 'Creating account...' : 'Create account'}
            </button>

            <p className="text-center text-sm text-[#A1A1AA]">
              Already have an account?{' '}
              <button
                type="button"
                onClick={() => {
                  clearFeedback();
                  onStepChange('signin');
                }}
                className="underline font-semibold text-[#F5F5F5] hover:text-[#E53935]"
              >
                Sign in
              </button>
            </p>
          </form>
        </main>
      </div>
    );
  }

  // 5. FORGOT PASSWORD
  if (step === 'forgot') {
    return (
      <div className="min-h-screen bg-[#111113] text-[#F5F5F5] flex flex-col">
        {renderBackHeader('signin')}
        <main className="flex-1 flex items-center justify-center px-5 pb-10">
          <form onSubmit={handleForgotPassword} className="w-full max-w-md space-y-5">
            <CoachAvatar variant="hero" expression="idle" className="h-[180px]" />
            <div>
              <h1 className="text-3xl font-bold tracking-tight">Reset your password.</h1>
              <p className="mt-2 text-[#A1A1AA]">
                Enter your email and we&apos;ll send you a reset link.
              </p>
            </div>
            {error && (
              <div role="alert" className="p-3.5 rounded-xl bg-[#3A1618] border border-[#E53935]/40 text-sm text-[#FFD2D0]">
                {error}
              </div>
            )}
            {infoMessage && (
              <div className="p-3.5 rounded-xl bg-[#1B2620] border border-emerald-500/30 text-sm text-emerald-200">
                {infoMessage}
              </div>
            )}
            <div className="space-y-1.5">
              <label htmlFor="forgot-email" className="block text-sm font-medium">
                Email
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#8E8E98] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="forgot-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Enter your email"
                  className="w-full min-h-[48px] pl-10 pr-4 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-[#F5F5F5] placeholder-[#71717A] focus:outline-none focus:border-[#E53935]"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] disabled:opacity-50 text-white font-semibold"
            >
              {loading ? 'Sending...' : 'Send reset link'}
            </button>
            <p className="text-center text-sm text-[#A1A1AA]">
              Back to sign in?{' '}
              <button
                type="button"
                onClick={() => onStepChange('signin')}
                className="underline font-semibold text-[#F5F5F5]"
              >
                Sign in
              </button>
            </p>
          </form>
        </main>
      </div>
    );
  }

  // 6. VERIFY EMAIL
  if (step === 'verify_email') {
    return (
      <div className="min-h-screen bg-[#111113] text-[#F5F5F5] flex flex-col">
        {renderBackHeader('signup')}
        <main className="flex-1 flex items-center justify-center px-5 pb-10">
          <div className="w-full max-w-md space-y-6">
            <div className="rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] p-5 flex items-center justify-center gap-4">
              <Mail className="w-12 h-12 text-[#A1A1AA]" />
              <CoachAvatar variant="portrait" expression="playful" className="h-[140px] max-w-[160px] mx-0" />
            </div>

            <div>
              <h1 className="text-3xl font-bold tracking-tight">Check your inbox.</h1>
              <p className="mt-2 text-[#A1A1AA]">
                We sent a confirmation link to{' '}
                <span className="text-[#F5F5F5] font-semibold">
                  {currentUser?.email || email}
                </span>
                .
              </p>
            </div>

            {error && (
              <div role="alert" className="p-3.5 rounded-xl bg-[#3A1618] border border-[#E53935]/40 text-sm text-[#FFD2D0]">
                {error}
              </div>
            )}
            {infoMessage && (
              <div className="p-3.5 rounded-xl bg-[#1B2620] border border-emerald-500/30 text-sm text-emerald-200">
                {infoMessage}
              </div>
            )}

            <div className="space-y-3">
              <button
                type="button"
                disabled={loading}
                onClick={handleVerifyEmail}
                className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] disabled:opacity-50 text-white font-semibold"
              >
                {loading ? 'Confirming...' : "I've verified my email"}
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={async () => {
                  clearFeedback();
                  setLoading(true);
                  try {
                    await apiClient.resendConfirmation(currentUser?.email || email.trim());
                    setInfoMessage('A fresh confirmation link has been sent to your inbox.');
                  } catch (err) {
                    setError(err instanceof ApiError ? err.message : 'Could not resend confirmation.');
                  } finally {
                    setLoading(false);
                  }
                }}
                className="w-full min-h-[48px] rounded-xl border border-[#34343D] hover:bg-[#1B1B1F] text-[#F5F5F5] font-medium inline-flex items-center justify-center gap-2"
              >
                <RefreshCw className="w-4 h-4" />
                Resend email
              </button>
            </div>

            <div className="text-center">
              <button
                type="button"
                onClick={() => onStepChange('signup')}
                className="text-sm underline text-[#A1A1AA] hover:text-[#F5F5F5]"
              >
                Change email
              </button>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // 7. UPDATE PASSWORD
  if (step === 'update_password') {
    return (
      <div className="min-h-screen bg-[#111113] text-[#F5F5F5] flex flex-col">
        {renderBackHeader('signin')}
        <main className="flex-1 flex items-center justify-center px-5 pb-10">
          <form onSubmit={handleUpdatePassword} className="w-full max-w-md space-y-5">
            <div>
              <h1 className="text-3xl font-bold tracking-tight">A fresh start.</h1>
              <p className="mt-2 text-[#A1A1AA]">Create a new password for your account.</p>
            </div>
            {error && (
              <div role="alert" className="p-3.5 rounded-xl bg-[#3A1618] border border-[#E53935]/40 text-sm text-[#FFD2D0]">
                {error}
              </div>
            )}
            <div className="space-y-1.5">
              <label htmlFor="new-pass" className="block text-sm font-medium">
                New password
              </label>
              <input
                id="new-pass"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Create a new password"
                className="w-full min-h-[48px] px-4 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-[#F5F5F5] focus:outline-none focus:border-[#E53935]"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="confirm-pass" className="block text-sm font-medium">
                Confirm password
              </label>
              <input
                id="confirm-pass"
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Confirm your password"
                className="w-full min-h-[48px] px-4 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-[#F5F5F5] focus:outline-none focus:border-[#E53935]"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold"
            >
              {loading ? 'Saving...' : 'Save password'}
            </button>
          </form>
        </main>
      </div>
    );
  }

  const selectedGoalObj = getOnboardingGoal(selectedGoal);
  const selectedFrictionObj = getOnboardingFriction(selectedFriction);
  const goalIcons: Record<OnboardingGoalId, React.ReactNode> = {
    start_conversations: <MessageCircle className="w-5 h-5" />,
    better_dates_flirting: <Sparkles className="w-5 h-5" />,
    handle_rejection: <Compass className="w-5 h-5" />,
    clear_boundaries: <Shield className="w-5 h-5" />,
  };

  // 8. ONBOARDING STEP 1: PERSONAL GOAL
  if (step === 'goal') {
    return (
      <div className="min-h-screen bg-[#111113] text-[#F5F5F5] flex flex-col">
        {renderBackHeader('welcome')}
        <main className="flex-1 flex items-center justify-center px-5 pb-10">
          <div className="w-full max-w-lg space-y-5">
            {renderOnboardingProgress(1)}

            <div className="grid grid-cols-5 items-center gap-3">
              <div className="col-span-3">
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight leading-tight">
                  {firstName ? `Hey ${firstName}. What brought you here?` : 'What brought you here?'}
                </h1>
                <p className="mt-1.5 text-sm text-[#A1A1AA]">
                  Pick what matters most right now so we train for real moments, not canned lines.
                </p>
              </div>
              <div className="col-span-2">
                <CoachAvatar
                  variant="portrait"
                  expression="analytical"
                  action="lean_in"
                  actionNonce={ONBOARDING_GOALS.findIndex((g) => g.id === selectedGoal) + 1}
                  className="h-[132px]"
                />
              </div>
            </div>

            <div className="space-y-2.5" role="radiogroup" aria-label="Primary coaching goal">
              {ONBOARDING_GOALS.map((option) => {
                const active = selectedGoal === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setSelectedGoal(option.id)}
                    className={`w-full text-left px-4 py-3.5 rounded-2xl border flex items-center gap-3.5 min-h-[68px] ${
                      active
                        ? 'bg-[#211517] border-[#E53935]'
                        : 'bg-[#1B1B1F] border-[#2E2E36] hover:border-[#42424E]'
                    }`}
                  >
                    <span
                      className={`w-10 h-10 rounded-xl inline-flex items-center justify-center shrink-0 ${
                        active ? 'bg-[#E53935]/15 text-[#E53935]' : 'bg-[#26262D] text-[#A1A1AA]'
                      }`}
                    >
                      {goalIcons[option.id]}
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block font-semibold text-sm sm:text-base text-[#F5F5F5]">
                        {option.title}
                      </span>
                      <span className="block text-xs sm:text-sm text-[#A1A1AA]">{option.subtitle}</span>
                    </span>
                    <span
                      className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                        active ? 'border-[#E53935]' : 'border-[#52525E]'
                      }`}
                    >
                      {active && <span className="w-2.5 h-2.5 rounded-full bg-[#E53935]" />}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Immediate Coach Reaction so user feels noticed */}
            <div className="p-4 rounded-2xl bg-[#19191E] border border-[#2C2C36] border-l-2 border-l-[#E53935]">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#E53935]">
                Coach&apos;s take
              </p>
              <p className="mt-1 text-sm text-[#E4E4E7] leading-relaxed">
                &ldquo;{selectedGoalObj.coachReaction}&rdquo;
              </p>
            </div>

            <button
              type="button"
              onClick={() => onStepChange('friction')}
              className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold text-base inline-flex items-center justify-center gap-2 transition-colors"
            >
              <span>Continue</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </main>
      </div>
    );
  }

  // 9. ONBOARDING STEP 2: BIGGEST FRICTION POINT
  if (step === 'friction') {
    return (
      <div className="min-h-screen bg-[#111113] text-[#F5F5F5] flex flex-col">
        {renderBackHeader('goal')}
        <main className="flex-1 flex items-center justify-center px-5 pb-10">
          <div className="w-full max-w-lg space-y-5">
            {renderOnboardingProgress(2)}

            <div className="grid grid-cols-5 items-center gap-3">
              <div className="col-span-3">
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight leading-tight">
                  {firstName
                    ? `Be honest, ${firstName}. Where do you get stuck?`
                    : 'Be honest. Where do you get stuck?'}
                </h1>
                <p className="mt-1.5 text-sm text-[#A1A1AA]">
                  Knowing your habit lets me catch it in real time while we talk.
                </p>
              </div>
              <div className="col-span-2">
                <CoachAvatar
                  variant="portrait"
                  expression="straight_talk"
                  action="point"
                  actionNonce={ONBOARDING_FRICTIONS.findIndex((f) => f.id === selectedFriction) + 1}
                  className="h-[132px]"
                />
              </div>
            </div>

            <div className="space-y-2.5" role="radiogroup" aria-label="Main conversation friction">
              {ONBOARDING_FRICTIONS.map((option) => {
                const active = selectedFriction === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setSelectedFriction(option.id)}
                    className={`w-full text-left px-4 py-3.5 rounded-2xl border flex items-center gap-3.5 min-h-[68px] ${
                      active
                        ? 'bg-[#211517] border-[#E53935]'
                        : 'bg-[#1B1B1F] border-[#2E2E36] hover:border-[#42424E]'
                    }`}
                  >
                    <span className="flex-1 min-w-0">
                      <span className="block font-semibold text-sm sm:text-base text-[#F5F5F5]">
                        {option.title}
                      </span>
                      <span className="block text-xs sm:text-sm text-[#A1A1AA]">{option.subtitle}</span>
                    </span>
                    <span
                      className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                        active ? 'border-[#E53935]' : 'border-[#52525E]'
                      }`}
                    >
                      {active && <span className="w-2.5 h-2.5 rounded-full bg-[#E53935]" />}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="p-4 rounded-2xl bg-[#19191E] border border-[#2C2C36] border-l-2 border-l-[#E53935]">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#E53935]">
                I hear this a lot
              </p>
              <p className="mt-1 text-sm text-[#E4E4E7] leading-relaxed">
                &ldquo;{selectedFrictionObj.coachReaction}&rdquo;
              </p>
            </div>

            <button
              type="button"
              onClick={() => onStepChange('intensity')}
              className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold text-base inline-flex items-center justify-center gap-2 transition-colors"
            >
              <span>Pick your coaching style</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </main>
      </div>
    );
  }

  // 10. ONBOARDING STEP 3: COACHING INTENSITY + LIVE PERSONALIZED PREVIEW
  const intensityOptions: Array<{
    id: CoachIntensity;
    icon: React.ReactNode;
  }> = [
    { id: 'supportive', icon: <Heart className="w-5 h-5" /> },
    { id: 'straight_talk', icon: <MessageCircle className="w-5 h-5" /> },
    { id: 'brutally_honest', icon: <Flame className="w-5 h-5" /> },
  ];

  if (step === 'intensity') {
    const coachPreviewLine = getPersonalizedStylePreview(
      selectedIntensity,
      selectedFriction,
      firstName
    );
    const previewExpression =
      selectedIntensity === 'supportive'
        ? 'encouraging'
        : selectedIntensity === 'brutally_honest'
          ? 'sarcastic'
          : 'straight_talk';

    return (
      <div className="min-h-screen bg-[#111113] text-[#F5F5F5] flex flex-col">
        {renderBackHeader('friction')}
        <main className="flex-1 flex items-center justify-center px-5 pb-10">
          <div className="w-full max-w-lg space-y-5">
            {renderOnboardingProgress(3)}

            <div className="grid grid-cols-5 items-center gap-3">
              <div className="col-span-3">
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight leading-tight">
                  {firstName ? `How direct should I be, ${firstName}?` : 'How direct should I be?'}
                </h1>
                <p className="mt-1.5 text-sm text-[#A1A1AA]">
                  Tap each style to hear how I&apos;d coach you through {selectedFrictionObj.shortLabel}.
                </p>
              </div>
              <div className="col-span-2">
                <CoachAvatar
                  variant="portrait"
                  expression={previewExpression}
                  action={
                    selectedIntensity === 'supportive'
                      ? 'approve'
                      : selectedIntensity === 'brutally_honest'
                        ? 'shrug'
                        : 'point'
                  }
                  actionNonce={
                    selectedIntensity === 'supportive'
                      ? 1
                      : selectedIntensity === 'straight_talk'
                        ? 2
                        : 3
                  }
                  className="h-[136px]"
                />
              </div>
            </div>

            <div className="space-y-2.5" role="radiogroup" aria-label="Coaching intensity">
              {intensityOptions.map(({ id, icon }) => {
                const meta = INTENSITY_META[id];
                const active = selectedIntensity === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setSelectedIntensity(id)}
                    className={`w-full text-left px-4 py-3.5 rounded-2xl border flex items-center gap-3.5 min-h-[70px] ${
                      active
                        ? 'bg-[#211517] border-[#E53935]'
                        : 'bg-[#1B1B1F] border-[#2E2E36] hover:border-[#42424E]'
                    }`}
                  >
                    <span
                      className={`w-10 h-10 rounded-xl inline-flex items-center justify-center shrink-0 ${
                        active ? 'bg-[#E53935]/15 text-[#E53935]' : 'bg-[#26262D] text-[#A1A1AA]'
                      }`}
                    >
                      {icon}
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block font-semibold text-base text-[#F5F5F5]">
                        {meta.label}
                      </span>
                      <span className="block text-xs sm:text-sm text-[#A1A1AA]">{meta.tagline}</span>
                    </span>
                    <span
                      className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                        active ? 'border-[#E53935]' : 'border-[#52525E]'
                      }`}
                    >
                      {active && <span className="w-2.5 h-2.5 rounded-full bg-[#E53935]" />}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Live personalized voice preview tailored to their name, friction, and chosen style */}
            <div className="p-4 rounded-2xl bg-[#19191E] border border-[#2E2E38] border-l-2 border-l-[#E53935] space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#E53935]">
                How I&apos;ll talk to you · {INTENSITY_META[selectedIntensity].label}
              </p>
              <p className="text-sm sm:text-[15px] text-[#F5F5F5] leading-relaxed">
                &ldquo;{coachPreviewLine}&rdquo;
              </p>
            </div>

            <button
              type="button"
              onClick={() => onStepChange('plan_ready')}
              className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold text-base inline-flex items-center justify-center gap-2 transition-colors"
            >
              <span>See my game plan</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </main>
      </div>
    );
  }

  // 11. ONBOARDING STEP 4: COACH'S FIRST TAKE / PERSONALIZED GAME PLAN
  return (
    <div className="min-h-screen bg-[#111113] text-[#F5F5F5] flex flex-col relative overflow-x-hidden">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-1/2 -translate-x-1/2 w-[500px] h-[300px] rounded-full blur-3xl opacity-65"
        style={{
          background:
            'radial-gradient(circle at 50% 42%, rgba(145, 22, 30, 0.36) 0%, rgba(17, 17, 19, 0) 75%)',
        }}
      />
      <div className="relative z-10">{renderBackHeader('intensity')}</div>

      <main className="relative z-10 flex-1 flex items-center justify-center px-5 pb-10">
        <div className="w-full max-w-lg space-y-5">
          {renderOnboardingProgress(4)}

          <div className="flex flex-col items-center text-center">
            <CoachAvatar
              variant="portrait"
              expression="encouraging"
              action="celebrate"
              showBurgundyGlow
              className="h-[168px]"
            />
            <h1 className="mt-2 text-2xl sm:text-3xl font-bold tracking-tight leading-tight">
              {firstName ? `I've got a clear read on you, ${firstName}.` : "I've got a clear read on your goals."}
            </h1>
            <p className="mt-1.5 text-sm text-[#A1A1AA] max-w-md">
              Your live voice coach is calibrated for {selectedGoalObj.shortLabel} in{' '}
              <span className="text-[#F5F5F5] font-medium">{INTENSITY_META[selectedIntensity].label}</span> mode.
            </p>
          </div>

          {error && (
            <div role="alert" className="p-3.5 rounded-xl bg-[#3A1618] border border-[#E53935]/40 text-sm text-[#FFD2D0]">
              {error}
            </div>
          )}

          <div className="space-y-2.5">
            <div className="p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] flex items-start gap-3">
              <span className="w-9 h-9 rounded-xl bg-[#25252D] text-[#E53935] inline-flex items-center justify-center shrink-0 mt-0.5">
                <Target className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <p className="text-xs text-[#8E8E98]">Your focus</p>
                <p className="text-sm sm:text-base font-semibold text-[#F5F5F5]">{selectedGoalObj.title}</p>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] flex items-start gap-3">
              <span className="w-9 h-9 rounded-xl bg-[#25252D] text-[#E53935] inline-flex items-center justify-center shrink-0 mt-0.5">
                <Flame className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <p className="text-xs text-[#8E8E98]">Habit we&apos;ll break</p>
                <p className="text-sm sm:text-base font-semibold text-[#F5F5F5]">
                  {selectedFrictionObj.title}
                </p>
                <p className="text-xs text-[#A1A1AA] mt-0.5">
                  Style: {INTENSITY_META[selectedIntensity].label} — {INTENSITY_META[selectedIntensity].tagline}
                </p>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[#211517] border border-[#E53935]/45 flex items-start gap-3">
              <span className="w-9 h-9 rounded-xl bg-[#E53935]/15 text-[#E53935] inline-flex items-center justify-center shrink-0 mt-0.5">
                <Mic className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <p className="text-xs font-medium text-[#FF9B98]">Your first live voice drill</p>
                <p className="text-sm text-[#F5F5F5] mt-0.5 leading-snug">{selectedGoalObj.firstDrill}</p>
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void handleCompleteOnboarding()}
            className="w-full min-h-[54px] rounded-2xl bg-[#E53935] hover:bg-[#F04540] disabled:opacity-50 text-white font-bold text-base inline-flex items-center justify-center gap-2 transition-colors"
          >
            <span>{loading ? 'Preparing your coach...' : 'Meet your coach'}</span>
            {!loading && <ArrowRight className="w-5 h-5" />}
          </button>
        </div>
      </main>
    </div>
  );
};
