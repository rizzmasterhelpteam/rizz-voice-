import React from 'react';
import { RefreshCw } from 'lucide-react';
import { clearCachedSessionSnapshot } from '../lib/cache';

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error): void {
    console.error('Rizz Voice UI recovered from error:', error);
  }

  private handleReload = () => {
    this.setState({ hasError: false });
    window.location.reload();
  };

  private handleResetCacheAndReload = () => {
    clearCachedSessionSnapshot();
    this.setState({ hasError: false });
    window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen bg-[#111113] text-[#F5F5F5] flex items-center justify-center px-5">
        <div className="w-full max-w-sm rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] p-6 text-center space-y-4">
          <h1 className="text-2xl font-bold tracking-tight">Something tripped up.</h1>
          <p className="text-sm text-[#A1A1AA]">
            Your account and saved sessions are safe on the server. Reload to jump back in.
          </p>
          <div className="space-y-2.5 pt-1">
            <button
              type="button"
              onClick={this.handleReload}
              className="w-full min-h-[48px] rounded-xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold inline-flex items-center justify-center gap-2"
            >
              <RefreshCw className="w-4 h-4" />
              Reload Rizz Voice
            </button>
            <button
              type="button"
              onClick={this.handleResetCacheAndReload}
              className="w-full min-h-[44px] rounded-xl border border-[#32323A] hover:bg-[#23232B] text-xs font-medium text-[#D4D4D8]"
            >
              Clear local cache &amp; reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}
