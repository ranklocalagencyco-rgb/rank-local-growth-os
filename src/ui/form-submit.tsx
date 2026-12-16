"use client";

import { useFormStatus } from "react-dom";

export function FormSubmit({ label, pendingLabel }: { label: string; pendingLabel: string }) {
  const { pending } = useFormStatus();
  return (
    <button className="button primary" type="submit" disabled={pending} aria-busy={pending}>
      <span aria-live="polite">{pending ? pendingLabel : label}</span>
    </button>
  );
}
