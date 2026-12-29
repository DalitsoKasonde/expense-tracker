"use client";

import { useEffect } from "react";

// The Add button is outside the page whose list it changes; see entries-bus.
const EVENT_NAME = "expense-tracker:planning-changed";

export function notifyPlanningChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT_NAME));
}

export function usePlanningChanged(onChange: () => void) {
  useEffect(() => {
    window.addEventListener(EVENT_NAME, onChange);
    return () => window.removeEventListener(EVENT_NAME, onChange);
  }, [onChange]);
}
