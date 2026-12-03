import { type ReactNode } from "react";

/**
 * A widget card that adapts to its container size using CSS container queries.
 * Works in inline mode (inside a chat card) and page mode (full-width content).
 * @param props.children - The card's content.
 * @param props.title - Optional title shown above the content.
 * @param props.className - Additional CSS classes.
 */
export function WidgetCard({
 children,
 title,
 className = "",
}: {
 children: ReactNode;
 title?: string;
 className?: string;
}) {
 return (
 <div className={`widget-card ${className}`}>
 {title && <h3 className="widget-card-title">{title}</h3>}
 <div className="widget-card-body">{children}</div>
 </div>
 );
}