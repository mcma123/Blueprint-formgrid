import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from "react";
import { cn } from "../../lib/cn";

export function Label({
  children,
  htmlFor,
  className,
}: {
  children: ReactNode;
  htmlFor?: string;
  className?: string;
}) {
  return (
    <label htmlFor={htmlFor} className={cn("label-tech block text-[10px] opacity-70", className)}>
      {children}
    </label>
  );
}

const control =
  "w-full rounded-[3px] border px-3 text-sm outline-none transition-colors focus:border-active disabled:opacity-60";

export function Input({ className, ...p }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input className={cn(control, "h-9 border-line bg-white text-carbon", className)} {...p} />
  );
}

export function WsInput({ className, ...p }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        control,
        "h-8 border-[var(--ws-border)] bg-[var(--ws-panel)] text-[var(--ws-text)] focus:border-[var(--ws-accent)]",
        className,
      )}
      {...p}
    />
  );
}

export function Select({ className, children, ...p }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cn(control, "h-9 border-line bg-white text-carbon", className)} {...p}>
      {children}
    </select>
  );
}

export function WsSelect({ className, children, ...p }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        control,
        "h-8 border-[var(--ws-border)] bg-[var(--ws-panel)] text-[var(--ws-text)]",
        className,
      )}
      {...p}
    >
      {children}
    </select>
  );
}
