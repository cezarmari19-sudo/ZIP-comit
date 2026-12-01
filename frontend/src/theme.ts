import { useMemo } from "react";
import { Appearance, ImageStyle, StyleSheet, TextStyle, useColorScheme, ViewStyle } from "react-native";

export type ColorScheme = "light" | "dark";

const light = {
  surface: "#0c0d0f",
  onSurface: "#f4f4f5",
  surfaceSecondary: "#18191c",
  onSurfaceSecondary: "#f4f4f5",
  surfaceTertiary: "#27282d",
  onSurfaceTertiary: "#a1a1aa",
  surfaceInverse: "#f4f4f5",
  onSurfaceInverse: "#0c0d0f",
  muted: "#71717a",
  brand: "#f97316",
  onBrand: "#0c0d0f",
  brandPrimary: "#f97316",
  onBrandPrimary: "#0c0d0f",
  brandSecondary: "#ea580c",
  onBrandSecondary: "#ffffff",
  brandTertiary: "#2e1a0e",
  onBrandTertiary: "#f97316",
  success: "#22c55e",
  onSuccess: "#0c0d0f",
  warning: "#eab308",
  onWarning: "#0c0d0f",
  error: "#ef4444",
  onError: "#0c0d0f",
  info: "#3b82f6",
  onInfo: "#0c0d0f",
  border: "#27282d",
  borderStrong: "#f97316",
  divider: "#27282d",
};

export type ThemeColors = typeof light;
export const defaultScheme = "light" satisfies ColorScheme;
export const themes: { light: ThemeColors; dark?: ThemeColors } = { light };

export function setColorScheme(scheme: ColorScheme | null) {
  Appearance.setColorScheme?.(scheme ?? "unspecified");
}

setColorScheme(themes.dark ? null : defaultScheme);

export function useTheme(): { scheme: ColorScheme; colors: ThemeColors } {
  const system = useColorScheme();
  const scheme: ColorScheme = (system === "light" || system === "dark") && themes[system] ? system : defaultScheme;
  return { scheme, colors: themes[scheme] ?? themes.light };
}

type StyleMap = Record<string, ViewStyle | TextStyle | ImageStyle>;

export function makeStyles<T extends StyleMap>(
  factory: (colors: ThemeColors) => T,
): () => T {
  return function useStyles(): T {
    const { colors } = useTheme();
    return useMemo(() => StyleSheet.create(factory(colors)) as T, [colors]);
  };
}