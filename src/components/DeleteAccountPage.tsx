import { useState } from 'react';
import { apiClient, ApiError } from '../lib/client';
import { clearCachedSessionSnapshot, clearCoachDraft, clearLastEmail } from '../lib/cache';
import { BrandMark } from './BrandMark';

export function DeleteAccountPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [error, setError] = useState('');

  return (
    <main className="min-h-screen bg-[#111113] px-5 py-12 text-[#F5F5F5]">
      <div className="mx-auto max-w-md space-y-5">
        <a href="/" className="inline-block"><BrandMark size="sm" /></a>
        <h1 className="text-3xl font-bold tracking-tight">{deleted ? 'Account deleted' : 'Delete your Rizz Voice account'}</h1>
        {deleted ? (
          <p role="status" className="text-[#D4D4D8]">Your account and saved app data have been deleted.</p>
        ) : (
          <>
            <p className="text-sm text-[#D4D4D8]">This permanently deletes your account, profile, private notes, saved sessions, usage records, and reports. Manage any active subscription separately in Google Play.</p>
            <form className="space-y-4" onSubmit={async (event) => {
              event.preventDefault();
              if (busy || !confirmed) return;
              setError('');
              setBusy(true);
              try {
                const { user } = await apiClient.signIn({ email: email.trim(), password });
                await apiClient.deleteAccount(password, true);
                clearCachedSessionSnapshot();
                clearCoachDraft(user.id);
                clearLastEmail();
                setPassword('');
                setEmail('');
                setDeleted(true);
              } catch (err) {
                setError(err instanceof ApiError ? err.message : 'Could not delete the account. Try again.');
              } finally {
                setBusy(false);
              }
            }}>
              <label className="block text-sm font-medium">Account email
                <input type="email" required autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)}
                  className="mt-1 block w-full rounded-xl bg-[#1B1B1F] p-3 border border-[#34343D]" />
              </label>
              <label className="block text-sm font-medium">Password
                <input type="password" required autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)}
                  className="mt-1 block w-full rounded-xl bg-[#1B1B1F] p-3 border border-[#34343D]" />
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
                I understand that account deletion is permanent.
              </label>
              {error && <p role="alert" className="text-sm text-[#FFD2D0]">{error}</p>}
              <button type="submit" disabled={!confirmed || busy} className="w-full min-h-12 rounded-xl bg-[#E53935] font-semibold disabled:opacity-50">
                {busy ? 'Deleting…' : 'Permanently delete my account'}
              </button>
            </form>
            <a href="/" className="inline-block text-sm underline">Back to Rizz Voice or reset your password</a>
          </>
        )}
      </div>
    </main>
  );
}
