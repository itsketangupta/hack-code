import theme from "@shikijs/themes/github-dark";

export function tokenColors() {
  const colors = new Set([theme.colors["editor.foreground"], ...theme.tokenColors
    .map((rule) => rule.settings?.foreground)].filter((color) => /^#[a-f0-9]{6}$/i.test(color || "")));
  return [...colors].map((color) => `.syntax-layer .tm-${color.slice(1).toLowerCase()} { color: ${color}; }`).join("\n");
}
