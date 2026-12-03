"use client";

import { useEffect } from "react";
import { rememberDemoIntent } from "@/actions/demo-intent";

/** Keeps the demo choice for after sign-up, wherever Clerk ends up sending them. */
export function RememberDemoIntent() {
  useEffect(() => {
    void rememberDemoIntent();
  }, []);
  return null;
}
