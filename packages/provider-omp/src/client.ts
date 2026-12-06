import { ProviderDriverKind } from "@t3tools/contracts";
import { defineProviderClient } from "@t3tools/provider-core/client";

import { OmpSettings } from "./settings.ts";

// OMP's mark from https://omp.sh/favicon.svg (viewBox 0 0 64 64).
const TILE =
  "M12 0H52A12 12 0 0 1 64 12V52A12 12 0 0 1 52 64H12A12 12 0 0 1 0 52V12A12 12 0 0 1 12 0Z";
const GLYPH = "M10 14h45v9h-9v33h-9V23h-9v22h-9V23h-9z";

export const ompClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("omp"),
  label: "OMP",
  featured: false,
  badgeLabel: "Early Access",
  settingsSchema: OmpSettings,
  icon: {
    viewBox: "0 0 64 64",
    // OMP's own tile in both themes: on a dark background it recedes and the glyph carries the mark.
    fill: { light: "#0f0a14", dark: "#0f0a14" },
    paths: [
      // The glyph is a hole in the tile, so a monochrome icon still shows it.
      { d: `${TILE}${GLYPH}`, fillRule: "evenodd" },
      {
        d: GLYPH,
        // The favicon's bounding-box gradient, in the user space this icon renders it in.
        gradient: {
          x1: 10,
          y1: 14,
          x2: 55,
          y2: 56,
          stops: [
            { offset: 0, color: "#f84fcc" },
            { offset: 0.5, color: "#9362f4" },
            { offset: 1, color: "#00dbe4" },
          ],
        },
      },
    ],
  },
});
