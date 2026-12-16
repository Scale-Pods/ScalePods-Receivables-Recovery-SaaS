"use client";

import MorphOrb from "@/components/ui/ai-thiking-orb-and-input";

/** Standalone preview for the MorphOrb AI input. The app uses it inside AIChatCard. */
export default function MorphOrbDemo() {
  return (
    <div className="flex min-h-[450px] w-full items-center justify-center p-4">
      <MorphOrb />
    </div>
  );
}
