import { useEffect, useState } from 'react';
import { apiClient, ApiError } from '../lib/client';

export function PrivateNotes() {
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    apiClient.getNotes().then((data) => {
      if (!current) return;
      setNote(data.note);
      setAvailable(true);
    }).catch(() => {
      if (current) setError('Could not load your notes. Reopen this page to try again.');
    }).finally(() => {
      if (current) setLoading(false);
    });
    return () => { current = false; };
  }, []);

  return (
    <form className="rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] p-4 space-y-3" onSubmit={async (event) => {
      event.preventDefault();
      if (!available || busy) return;
      setError('');
      setMessage('');
      setBusy(true);
      try {
        const saved = await apiClient.saveNotes(note);
        setNote(saved.note);
        setMessage(saved.note ? 'Notes saved.' : 'Notes cleared.');
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Could not save your notes.');
      } finally {
        setBusy(false);
      }
    }}>
      <div>
        <label htmlFor="private-notes" className="block text-sm font-semibold text-[#F5F5F5]">Private notes</label>
        <p className="mt-1 text-xs text-[#A1A1AA]">Keep personal reminders here. These notes stay out of Gemini conversations. Empty the field and save to clear them.</p>
      </div>
      {loading ? <p role="status" className="text-sm">Loading notes…</p> : (
        <textarea id="private-notes" value={note} rows={4} onChange={(event) => setNote(event.target.value)}
          disabled={!available || busy} maxLength={4000} className="w-full rounded-xl bg-[#111113] p-3 text-sm border border-[#34343D]" />
      )}
      {message && <p role="status" className="text-sm text-emerald-200">{message}</p>}
      {error && <p role="alert" className="text-sm text-[#FFD2D0]">{error}</p>}
      <button type="submit" disabled={!available || busy}
        className="min-h-11 rounded-xl border border-[#34343D] px-4 text-sm font-semibold disabled:opacity-50">
        {busy ? 'Saving…' : 'Save notes'}
      </button>
    </form>
  );
}
