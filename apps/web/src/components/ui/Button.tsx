import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "../../lib/cn";

/** shadcn/ui-style button: square, bordered, technical labels; no heavy shadows (§3.1). */
export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap border transition-colors disabled:cursor-not-allowed disabled:opacity-50 rounded-[3px]",
  {
    variants: {
      variant: {
        primary: "border-active bg-active text-white hover:bg-[#1d4fd0]",
        dark: "border-carbon bg-carbon text-white hover:bg-[#2a2a2a]",
        outline: "border-current bg-transparent hover:bg-black/5",
        light: "border-white bg-white text-carbon hover:bg-ice",
        ghost: "border-transparent bg-transparent hover:bg-black/5",
        ws: "border-[var(--ws-border)] bg-[var(--ws-raised)] text-[var(--ws-text)] hover:border-[var(--ws-accent)]",
        wsGhost:
          "border-transparent bg-transparent text-[var(--ws-muted)] hover:text-[var(--ws-text)] hover:bg-[var(--ws-raised)]",
        wsDanger: "border-err/60 bg-transparent text-err hover:bg-err/10",
      },
      size: {
        sm: "h-7 px-2.5 text-[11px] font-[family-name:var(--font-tech)] uppercase tracking-[0.12em] font-semibold",
        md: "h-9 px-4 text-[12px] font-[family-name:var(--font-tech)] uppercase tracking-[0.12em] font-semibold",
        lg: "h-12 px-6 text-[13px] font-[family-name:var(--font-tech)] uppercase tracking-[0.14em] font-semibold",
        icon: "h-8 w-8 p-0",
      },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {}

export function Button({ className, variant, size, type = "button", ...props }: ButtonProps) {
  return (
    <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  );
}
