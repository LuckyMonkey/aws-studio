import { Moon, Sun } from "lucide-react";
import { toggleStudioTheme, useStudioTheme } from "../../theme";
import { cx } from "../../ui/classes";
import { mapFloatingButtonClasses } from "../map-styles";

export function ThemeToggle() {
  const dark = useStudioTheme() === "dark";
  const label = `Switch to ${dark ? "light" : "dark"} mode`;
  const Icon = dark ? Moon : Sun;
  return (
    <button
      type="button"
      className={cx(mapFloatingButtonClasses, "pointer-events-auto relative shrink-0 overflow-hidden")}
      aria-label={label}
      title={label}
      onClick={toggleStudioTheme}
    >
      <Icon
        size={20}
        strokeWidth={1.75}
        aria-hidden
        className={dark ? "text-sky-200" : "text-local-signal"}
      />
    </button>
  );
}
