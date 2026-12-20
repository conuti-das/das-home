import type { ReactNode } from "react";
import { Icon } from "@ui5/webcomponents-react";
import { useDashboardStore } from "@/stores/dashboardStore";
import { useLongPress } from "@/hooks/useLongPress";
import { getDomainStyle } from "@/utils/domainColors";
import { CardErrorBoundary } from "./CardErrorBoundary";
import "./PillCard.css";

interface PillCardProps {
  entityId: string;
  label?: string;
  value?: string | number;
  symbol?: string;
  icon?: string;
  variant?: "big" | "small";
  isOn?: boolean;
  barValue?: number;
  barColor?: string;
  onClick?: () => void;
  /**
   * Opens the unified detail popup. Tap opens it when the card has no own
   * `onClick` action; hold (500 ms) or right-click always opens it.
   */
  onMoreInfo?: () => void;
  children?: ReactNode;
  cardType: string;
  /** Dim the card to signal an unavailable/offline entity. */
  muted?: boolean;
}

export function PillCard({
  entityId,
  label,
  value,
  symbol,
  icon,
  variant = "big",
  isOn = false,
  barValue,
  barColor,
  onClick,
  onMoreInfo,
  children,
  cardType,
  muted = false,
}: PillCardProps) {
  const editMode = useDashboardStore((s) => s.editMode);
  const moreInfo = editMode ? undefined : onMoreInfo;
  const longPress = useLongPress(moreInfo);
  const handleClick = onClick ?? moreInfo;
  const style = getDomainStyle(entityId);

  const bg = isOn ? style.color : style.tint;
  const textColor = isOn ? "var(--dh-gray1000)" : "var(--dh-gray100)";
  const iconColor = isOn ? "var(--dh-gray1000)" : style.color;
  const actualBarColor = barColor || style.color;

  if (variant === "small") {
    return (
      <CardErrorBoundary cardType={cardType}>
        <div
          className="pill-card pill-card--small"
          style={{ background: bg, color: textColor, opacity: muted ? 0.55 : undefined }}
          onClick={handleClick}
          {...longPress}
        >
          {icon && (
            <div className="pill-card__icon-circle" style={{ background: style.iconBg }}>
              <Icon name={icon} style={{ color: iconColor, width: "var(--dh-icon-size)", height: "var(--dh-icon-size)" }} />
            </div>
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="pill-card__value--small" style={{ color: textColor }}>
              {value}{symbol && <span style={{ opacity: 0.7, marginLeft: 2 }}>{symbol}</span>}
            </div>
            {label && <div className="pill-card__label" style={{ color: textColor }}>{label}</div>}
          </div>
          {children}
          {editMode && <div className="pill-card__edit-overlay">{cardType}</div>}
        </div>
      </CardErrorBoundary>
    );
  }

  return (
    <CardErrorBoundary cardType={cardType}>
      <div
        className="pill-card pill-card--big"
        style={{ background: bg, color: textColor, opacity: muted ? 0.55 : undefined }}
        onClick={handleClick}
        {...longPress}
      >
        <div className="pill-card__top">
          <div className="pill-card__label" style={{ color: textColor }}>{label}</div>
          {icon && (
            <div className="pill-card__icon-circle" style={{ background: style.iconBg }}>
              <Icon name={icon} style={{ color: iconColor, width: "var(--dh-icon-size)", height: "var(--dh-icon-size)" }} />
            </div>
          )}
        </div>
        <div>
          {value !== undefined && (
            <div className="pill-card__value" style={{ color: textColor }}>
              {value}
              {symbol && <span style={{ fontSize: 14, fontWeight: 400, opacity: 0.7, marginLeft: 2 }}>{symbol}</span>}
            </div>
          )}
        </div>
        {children}
        {barValue !== undefined && (
          <>
            <div className="pill-card__bar-track" />
            <div className="pill-card__bar" style={{ width: `${Math.min(100, Math.max(0, barValue))}%`, background: actualBarColor }} />
          </>
        )}
        {editMode && <div className="pill-card__edit-overlay">{cardType}</div>}
      </div>
    </CardErrorBoundary>
  );
}
