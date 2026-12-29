import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Expenses by Inscribed",
    short_name: "Expenses",
    description: "A clear view of your money, accounts, goals, and investments.",
    id: "/",
    start_url: "/start",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#F4F8FC",
    theme_color: "#264E86",
    categories: ["finance", "productivity"],
    icons: [
      {
        src: "/icon-192.png",
        sizes: "192x192",
        type: "image/png",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
      },
      {
        // Byte-identical to the icon above, so it is the same file rather than a
        // second 512px download. The mark sits within the central ~63% of the
        // canvas, inside the maskable safe zone, so Android can crop it freely.
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
    shortcuts: [
      {
        name: "Today",
        short_name: "Today",
        description: "See what you chose for today",
        url: "/today",
        icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Finance",
        short_name: "Finance",
        description: "Open your money overview",
        url: "/finance",
        icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Portfolio",
        short_name: "Portfolio",
        description: "View stocks and government bonds",
        url: "/investments",
        icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
    ],
  };
}
