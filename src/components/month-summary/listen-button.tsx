"use client";

import { Square, Volume2 } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";

function subscribe() {
  return () => {};
}

/**
 * Reads text aloud with the device's own voice, in UK English where the
 * device has one. Nothing is sent anywhere. Hidden where the browser can't
 * speak.
 */
export function ListenButton({ text, label = "Listen" }: { text: string; label?: string }) {
  const supported = useSyncExternalStore(
    subscribe,
    () => typeof window !== "undefined" && "speechSynthesis" in window,
    () => false,
  );
  const [speaking, setSpeaking] = useState(false);

  // Stop talking if the card goes away.
  useEffect(() => () => window.speechSynthesis?.cancel(), []);

  if (!supported) return null;

  function listen() {
    const synth = window.speechSynthesis;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "en-GB";
    const voice = synth.getVoices().find((v) => v.lang === "en-GB" || v.lang === "en_GB");
    if (voice) utterance.voice = voice;
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => setSpeaking(false);
    setSpeaking(true);
    synth.speak(utterance);
  }

  function stop() {
    window.speechSynthesis.cancel();
    setSpeaking(false);
  }

  return speaking ? (
    <Button type="button" variant="secondary" onClick={stop}>
      <Square className="h-4 w-4" aria-hidden />
      Stop
    </Button>
  ) : (
    <Button type="button" variant="secondary" onClick={listen}>
      <Volume2 className="h-4 w-4" aria-hidden />
      {label}
    </Button>
  );
}
