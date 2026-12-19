import { createContext, type CSSProperties } from "react";
import { carriesOwnTile, ICONS, iconUrl, type IconBadges, type IconKey } from "../icons";
import { hexRgb, ICON_TINT, MAP_LOOK } from "../scene/look";
import { useStudioTheme } from "../theme";
import { cx } from "../ui/classes";

const iconSizes = {
  20: "size-5 flex-[0_0_20px]",
  22: "size-5.5 flex-[0_0_22px]",
  24: "size-6 flex-[0_0_24px]",
  26: "size-6.5 flex-[0_0_26px]",
  32: "size-8 flex-[0_0_32px]",
} as const;

/** The tile's corner and a generic glyph's inset keep the 24 px tile's proportions at 32 px. */
const tileCorners = (size: keyof typeof iconSizes) => (size === 32 ? "rounded-sm" : "rounded-[3px]");
const glyphInsets = (size: keyof typeof iconSizes) => (size === 32 ? "p-1" : "p-0.75");

/**
 * Each map resource's corner badges, by entity ID, from the scene the map paints. The map view
 * provides it around its inspector, so an inspector's identity icon carries the same badges.
 */
export const MapIconBadges = createContext<ReadonlyMap<string, IconBadges>>(new Map());

const badgeCorners = {
  14: { right: "-right-1 -bottom-1", left: "-left-1 -bottom-1", size: "size-3.5", inset: "p-px" },
  16: { right: "-right-[5px] -bottom-[5px]", left: "-left-[5px] -bottom-[5px]", size: "size-4", inset: "p-0.5" },
} as const;

/**
 * One corner badge, drawn as `drawRoleIconGraphite` paints it on the map: a role's own backdrop
 * and artwork for the current theme, AWS service artwork filling the badge, or a glyph on the dark
 * plate, framed in the icon's tint.
 */
function CornerBadge({ icon, artwork, corner, size }: {
  readonly icon: IconKey;
  readonly artwork?: string;
  readonly corner: "right" | "left";
  readonly size: keyof typeof badgeCorners;
}) {
  const role = MAP_LOOK[useStudioTheme()].badge.roles[icon];
  const glyph = role?.artwork ?? icon;
  const fills = !!artwork || carriesOwnTile(glyph);
  const [red, green, blue] = hexRgb(ICON_TINT[glyph]);
  const style: CSSProperties = {
    borderColor: `rgba(${red}, ${green}, ${blue}, 0.75)`,
    ...(role ? { backgroundColor: role.fill } : {}),
  };
  const geometry = badgeCorners[size];
  return (
    <img
      data-entity-badge={icon}
      data-corner={corner}
      className={cx(
        "absolute rounded-sm border object-cover",
        geometry[corner],
        geometry.size,
        !role && "bg-glyph-badge",
        !fills && geometry.inset,
      )}
      style={style}
      src={artwork ?? iconUrl(glyph)}
      alt={ICONS[icon][1]}
      title={ICONS[icon][1]}
    />
  );
}

/** Size belongs to the caller; badges and artwork stay owned by this component. */
export function EntityIcon({
  icon,
  badge,
  badges,
  size = 26,
  badgeSize = 16,
  className,
}: {
  readonly icon: IconKey;
  /** One lower-right badge; `badges` carries both corners and service artwork. */
  readonly badge?: IconKey;
  readonly badges?: IconBadges;
  readonly size?: keyof typeof iconSizes;
  readonly badgeSize?: 14 | 16;
  readonly className?: string;
}) {
  const corners = badges ?? (badge ? { right: badge } : undefined);
  if (corners?.right || corners?.left)
    return (
      <span data-entity-icon-wrap className={cx("relative inline-flex shrink-0", className)}>
        <EntityIcon icon={icon} size={size} />
        {corners.right ? <CornerBadge icon={corners.right} {...(corners.artwork ? { artwork: corners.artwork } : {})} corner="right" size={badgeSize} /> : null}
        {corners.left ? <CornerBadge icon={corners.left} corner="left" size={badgeSize} /> : null}
      </span>
    );
  return (
    <img
      data-entity-icon
      className={cx(
        iconSizes[size],
        tileCorners(size),
        "object-contain align-middle",
        ICONS[icon][0].startsWith("generic/") && cx("bg-glyph-tile", glyphInsets(size)),
        className,
      )}
      src={iconUrl(icon)}
      alt=""
      title={ICONS[icon][1]}
      aria-hidden
    />
  );
}
