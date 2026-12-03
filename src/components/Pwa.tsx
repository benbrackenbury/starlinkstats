"use client";

import { useEffect, useRef, useState } from "react";
import { pressProps } from "@/lib/press";

type InstallPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

declare global {
  interface Navigator {
    install?: () => Promise<void>;
  }
}

function isStandalone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches ||
    window.matchMedia("(display-mode: minimal-ui)").matches ||
    window.matchMedia("(display-mode: window-controls-overlay)").matches ||
    ("standalone" in navigator &&
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone))
  );
}

function canUseWebInstall() {
  return typeof Navigator.prototype.install === "function";
}

export function PwaRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }, []);
  return null;
}

function InstallIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M8 2.4v7.2M5.2 7.2 8 10l2.8-2.8M3.2 12.4h9.6"
      />
    </svg>
  );
}

export function InstallAppButton() {
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const promptRef = useRef<InstallPrompt | null>(null);

  useEffect(() => {
    if (isStandalone()) return;

    if (canUseWebInstall()) setAvailable(true);

    const onPrompt = (event: Event) => {
      event.preventDefault();
      promptRef.current = event as InstallPrompt;
      if (!canUseWebInstall()) setAvailable(true);
    };
    const onInstalled = () => {
      promptRef.current = null;
      setAvailable(false);
      setStatus("Installed.");
    };

    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (!available) {
    return status ? (
      <p className="visually-hidden" role="status">
        {status}
      </p>
    ) : null;
  }

  async function install() {
    if (busy) return;
    setBusy(true);
    try {
      const webInstall = navigator.install;
      if (webInstall) {
        await webInstall.call(navigator);
        setStatus("Installed.");
        setAvailable(false);
        return;
      }
      const pending = promptRef.current;
      promptRef.current = null;
      if (!pending) return;
      await pending.prompt();
      const { outcome } = await pending.userChoice;
      if (outcome === "accepted") {
        setStatus("Installed.");
        setAvailable(false);
      } else {
        setStatus("Installation canceled.");
        if (!promptRef.current) setAvailable(false);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        setStatus("Installation canceled.");
        if (!canUseWebInstall() && !promptRef.current) setAvailable(false);
      } else {
        setStatus("Installation could not start.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="hud-zoom-group install-app">
      <button
        type="button"
        className="hud-icon-btn"
        aria-label="Install Starlink Stats"
        title="Install app"
        aria-disabled={busy ? true : undefined}
        {...pressProps(() => {
          void install();
        })}
      >
        <InstallIcon />
      </button>
      <p className="visually-hidden" role="status">
        {status}
      </p>
    </div>
  );
}
