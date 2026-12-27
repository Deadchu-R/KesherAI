import React, { lazy, Suspense, useState, type ReactNode } from "react";
import { getLocale, he$, t } from "../../i18n";
import { Button } from "../../ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface LoadStatus {
  pendingContent: ReactNode;
  retry: () => void;
  retried: boolean;
}

function ChatLoadError({ pendingContent, retry, retried }: LoadStatus) {
  return (
    <>
      {pendingContent}
      <div className="row wrap small muted chat-lazy-error" role="status">
        <span>{L("לא הצלחנו לטעון את החלק הזה.", "This part of the chat couldn’t load.")}</span>
        <Button className="chip-text" onClick={retry}>{L("נסה שוב", "Retry")}</Button>
        {retried && (
          <Button className="chip-text" onClick={() => window.location.reload()}>{L("טען את הצ׳אט מחדש", "Reload chat")}</Button>
        )}
      </div>
    </>
  );
}

/**
 * Defers a conditional chat component and keeps its loading and error states local.
 * @param load - Imports the component when it first renders.
 * @param renderPending - Keeps existing content visible while ancillary controls load.
 */
export function lazyChat<P extends object>(load: () => Promise<{ default: (props: P) => ReactNode }>, renderPending?: (props: P) => ReactNode) {
  const newAttempt = () => lazy<(status: LoadStatus & { props: P }) => ReactNode>(async () => {
    try {
      const { default: Loaded } = await load();
      return { default: ({ props }: LoadStatus & { props: P }) => React.createElement(Loaded, props) };
    } catch {
      return { default: ChatLoadError };
    }
  });
  let latest = newAttempt();

  return function LazyChat(props: P) {
    const [{ component: Attempt, retried }, setAttempt] = useState(() => ({ component: latest, retried: false }));
    const retry = () => {
      // React caches the result on the lazy component. A fresh one can call the loader again.
      if (latest === Attempt) latest = newAttempt();
      setAttempt({ component: latest, retried: true });
    };
    const pendingContent = renderPending?.(props);

    return (
      <Suspense fallback={<>{pendingContent}<div className="chat-lazy-placeholder" role="status" aria-busy="true" aria-label={t("loading")} /></>}>
        <Attempt props={props} pendingContent={pendingContent} retry={retry} retried={retried} />
      </Suspense>
    );
  };
}
