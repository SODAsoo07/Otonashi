import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  scopeLabel?: string;
  resetKey?: string | number;
  fullScreen?: boolean;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  declare props: ErrorBoundaryProps;
  declare setState: (state: Partial<ErrorBoundaryState>) => void;

  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected error',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`[ErrorBoundary${this.props.scopeLabel ? `:${this.props.scopeLabel}` : ''}]`, error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  private handleReload = (): void => {
    window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const scope = this.props.scopeLabel;
    return (
      <div
        role="alert"
        data-testid="error-boundary-fallback"
        className={`flex flex-col items-center justify-center p-6 text-center ${
          this.props.fullScreen ? 'min-h-screen bg-[#f8f8f6]' : 'flex-1 min-h-[280px] rounded-2xl border border-rose-200 bg-rose-50/60 m-4'
        }`}
      >
        <div className="max-w-md space-y-3 rounded-2xl border border-rose-200 bg-white p-6 shadow-sm">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-rose-100 text-rose-600">
            <AlertTriangle size={22} />
          </div>
          <h2 className="text-sm font-black text-slate-800">
            {scope ? `${scope} 화면에서 오류가 발생했습니다` : '예상치 못한 오류가 발생했습니다'}
          </h2>
          <p className="text-xs font-bold leading-relaxed text-slate-500">
            자동 저장된 작업은 브라우저에 보관되어 있습니다. 다시 시도하거나 페이지를 새로고침해 주세요.
          </p>
          {this.state.errorMessage && (
            <pre className="max-h-24 overflow-auto rounded-lg bg-slate-50 p-2 text-left font-mono text-[10px] text-rose-700 border border-slate-200">
              {this.state.errorMessage}
            </pre>
          )}
          <div className="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleRetry}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-black text-white shadow-sm hover:bg-indigo-700"
            >
              <RotateCcw size={13} />
              다시 시도
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-black text-slate-700 hover:bg-slate-50"
            >
              새로고침
            </button>
          </div>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
