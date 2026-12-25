import { Children, Fragment, isValidElement, type ReactNode } from "react";

export const bandSignals = (
  children: ReactNode,
  supported: (s: string) => boolean,
): string[][] =>
  Children.toArray(children).flatMap((child): string[][] => {
    if (!isValidElement<{ signals?: string[]; children?: ReactNode }>(child))
      return [];
    if (child.type === Fragment)
      return bandSignals(child.props.children, supported);
    const signals = child.props.signals;
    if (!Array.isArray(signals)) return [];
    const active = signals.filter((signal) => supported(signal));
    return active.length > 0 ? [active] : [];
  });

export function SectionHead({
  title,
  keySlot,
}: {
  title?: string | undefined;
  keySlot?: ReactNode;
}) {
  if (!title && !keySlot) return null;
  return (
    <div className="section-head">
      {title && <h2>{title}</h2>}
      {keySlot}
    </div>
  );
}
